import { useUpdateSearchParams } from '@documenso/lib/client-only/hooks/use-update-search-params';
import { ZUrlSearchParamsSchema } from '@documenso/lib/types/search-params';
import { trpc } from '@documenso/trpc/react';
import { Badge } from '@documenso/ui/primitives/badge';
import { Button } from '@documenso/ui/primitives/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@documenso/ui/primitives/table';
import { useToast } from '@documenso/ui/primitives/use-toast';
import { msg } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import {
  BellRingIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  RefreshCwIcon,
  RotateCwIcon,
} from 'lucide-react';
import { useSearchParams } from 'react-router';

const PAGE_SIZE = 20;

const STATUS_STYLES: Record<string, string> = {
  SENT: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-200',
  FAILED: 'bg-red-100 text-red-900 dark:bg-red-900/40 dark:text-red-200',
  QUEUED: 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200',
  SKIPPED: 'bg-muted text-muted-foreground',
};

const STATUS_LABELS = {
  QUEUED: msg`Queued`,
  SENT: msg`Sent`,
  FAILED: msg`Failed`,
  SKIPPED: msg`Skipped`,
} as const;

const TRIGGER_LABELS = {
  SWEEP: msg`Sweep`,
  MANUAL: msg`Manual`,
  RETRY: msg`Retry`,
} as const;

type SigningReminderRecord = {
  id: string;
  batchId: string;
  recipientId: number;
  status: keyof typeof STATUS_LABELS | string;
  scheduledFor: string | Date | null;
  recipientEmail: string;
  recipientName: string;
  attempts: number;
  lastError: string | null;
  skipReason: string | null;
  sentAt: string | Date | null;
  createdAt: string | Date;
  batch: {
    id: string;
    trigger: keyof typeof TRIGGER_LABELS | string;
    total: number;
    sentCount: number;
    failedCount: number;
    skippedCount: number;
  };
  recipient: { token: string } | null;
};

const formatDate = (value: string | Date | null | undefined, locale: string) => {
  if (!value) {
    return '—';
  }

  return new Date(value).toLocaleString(locale || 'en', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

export const SigningReminderRecordsTable = ({ envelopeId }: { envelopeId: string }) => {
  const { _, i18n } = useLingui();
  const { toast } = useToast();
  const updateSearchParams = useUpdateSearchParams();
  const [searchParams] = useSearchParams();

  const parsedSearchParams = ZUrlSearchParamsSchema.parse(Object.fromEntries(searchParams ?? []));
  const currentPage = Number(parsedSearchParams.page) || 1;

  const utils = trpc.useUtils();

  const recordsQuery = trpc.envelope.reminder.findRecords.useQuery(
    {
      envelopeId,
      page: currentPage,
      perPage: PAGE_SIZE,
    },
    {
      placeholderData: (previousData) => previousData,
      refetchInterval: 10_000,
    },
  );

  const invalidateRecords = async () => {
    await utils.envelope.reminder.findRecords.invalidate({ envelopeId });
  };

  const triggerBatchMutation = trpc.envelope.reminder.triggerBatch.useMutation({
    onSuccess: (result) => {
      if (result.dispatchedCount === 0) {
        toast({
          title: _(msg`No due reminders`),
          description: _(
            msg`Every recipient is either not due yet or currently ineligible (expired, out of signing order, or no longer authorized).`,
          ),
        });
      } else {
        toast({
          title: _(msg`Reminder batch triggered`),
          description: _(msg`Queued ${result.dispatchedCount} reminder(s) across ${result.batchIds.length} batch(es).`),
        });
      }

      void invalidateRecords();
    },
    onError: (error) => {
      toast({
        title: _(msg`Failed to trigger reminders`),
        description: error.message,
        variant: 'destructive',
      });
    },
  });

  const requeueRecordMutation = trpc.envelope.reminder.requeueRecord.useMutation({
    onSuccess: () => {
      toast({
        title: _(msg`Reminder requeued`),
        description: _(msg`The failed reminder is being dispatched again with the latest recipient state.`),
      });
      void invalidateRecords();
    },
    onError: (error) => {
      toast({
        title: _(msg`Failed to requeue reminder`),
        description: error.message,
        variant: 'destructive',
      });
    },
  });

  const data = (recordsQuery.data?.data ?? []) as SigningReminderRecord[];
  const totalPages = recordsQuery.data?.totalPages ?? 1;

  const goToPage = (nextPage: number) => {
    const safePage = Math.min(Math.max(nextPage, 1), totalPages);
    updateSearchParams({ page: safePage });
  };

  return (
    <div className="space-y-4" data-testid="signing-reminder-records-table">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-semibold text-lg">
            <BellRingIcon className="h-5 w-5" />
            <Trans>Reminder Records</Trans>
          </h2>
          <p className="text-muted-foreground text-sm">
            <Trans>
              Every automatic reminder batch and delivery attempt for this document. Failed records can be requeued;
              dispatch always re-checks the latest authorization, signing order and deadline.
            </Trans>
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            loading={recordsQuery.isFetching}
            onClick={() => void recordsQuery.refetch()}
          >
            <RefreshCwIcon className="mr-2 h-4 w-4" />
            <Trans>Refresh</Trans>
          </Button>

          <Button
            size="sm"
            loading={triggerBatchMutation.isPending}
            onClick={() => triggerBatchMutation.mutate({ envelopeId })}
          >
            <BellRingIcon className="mr-2 h-4 w-4" />
            <Trans>Send due reminders now</Trans>
          </Button>
        </div>
      </div>

      <div className="overflow-x-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>
                <Trans>Batch</Trans>
              </TableHead>
              <TableHead>
                <Trans>Recipient</Trans>
              </TableHead>
              <TableHead>
                <Trans>Status</Trans>
              </TableHead>
              <TableHead>
                <Trans>Scheduled</Trans>
              </TableHead>
              <TableHead>
                <Trans>Attempts</Trans>
              </TableHead>
              <TableHead>
                <Trans>Result / Error</Trans>
              </TableHead>
              <TableHead className="text-right">
                <Trans>Actions</Trans>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {recordsQuery.isLoading ? (
              <TableRow>
                <TableCell colSpan={7} className="py-10 text-center text-muted-foreground">
                  <Trans>Loading reminder records…</Trans>
                </TableCell>
              </TableRow>
            ) : data.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="py-10 text-center text-muted-foreground">
                  <Trans>No reminder records yet. Trigger a batch or wait for the scheduled sweep.</Trans>
                </TableCell>
              </TableRow>
            ) : (
              data.map((record) => {
                const statusLabel = STATUS_LABELS[record.status as keyof typeof STATUS_LABELS];
                const triggerLabel =
                  TRIGGER_LABELS[record.batch.trigger as keyof typeof TRIGGER_LABELS] ?? record.batch.trigger;
                const isRequeuing =
                  requeueRecordMutation.isPending && requeueRecordMutation.variables?.id === record.id;

                return (
                  <TableRow key={record.id} data-testid={`reminder-record-${record.id}`}>
                    <TableCell className="align-top">
                      <div className="font-medium">{_(triggerLabel)}</div>
                      <div className="font-mono text-xs text-muted-foreground" title={record.batchId}>
                        {record.batchId.slice(0, 8)}
                      </div>
                      <div className="text-xs text-muted-foreground">{formatDate(record.createdAt, i18n.locale)}</div>
                    </TableCell>

                    <TableCell className="align-top">
                      <div className="font-medium">{record.recipientName || record.recipientEmail}</div>
                      <div className="text-xs text-muted-foreground">{record.recipientEmail}</div>
                      {record.recipient?.token ? (
                        <a
                          href={`/sign/${record.recipient.token}`}
                          target="_blank"
                          rel="noreferrer"
                          className="mt-1 inline-flex items-center gap-1 text-xs text-documenso-700 hover:underline"
                          data-testid={`reminder-signing-link-${record.id}`}
                        >
                          <ExternalLinkIcon className="h-3 w-3" />
                          <Trans>Open signing page</Trans>
                        </a>
                      ) : null}
                    </TableCell>

                    <TableCell className="align-top">
                      <Badge className={STATUS_STYLES[record.status] ?? STATUS_STYLES.QUEUED}>
                        {statusLabel ? _(statusLabel) : record.status}
                      </Badge>
                      {record.sentAt ? (
                        <div className="mt-1 text-xs text-muted-foreground">
                          {formatDate(record.sentAt, i18n.locale)}
                        </div>
                      ) : null}
                    </TableCell>

                    <TableCell className="align-top text-sm">{formatDate(record.scheduledFor, i18n.locale)}</TableCell>

                    <TableCell className="align-top text-sm">{record.attempts}</TableCell>

                    <TableCell className="max-w-xs align-top">
                      {record.status === 'FAILED' && record.lastError ? (
                        <p className="text-xs text-red-700 dark:text-red-300" title={record.lastError}>
                          {record.lastError.length > 160 ? `${record.lastError.slice(0, 160)}…` : record.lastError}
                        </p>
                      ) : record.skipReason ? (
                        <p className="text-xs text-muted-foreground">{record.skipReason}</p>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </TableCell>

                    <TableCell className="text-right align-top">
                      {record.status === 'FAILED' ? (
                        <Button
                          variant="outline"
                          size="sm"
                          loading={isRequeuing}
                          onClick={() => requeueRecordMutation.mutate({ id: record.id })}
                          data-testid={`requeue-reminder-${record.id}`}
                        >
                          <RotateCwIcon className="mr-2 h-4 w-4" />
                          <Trans>Requeue</Trans>
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>

      {totalPages > 1 ? (
        <div className="flex items-center justify-end gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={currentPage <= 1 || recordsQuery.isFetching}
            onClick={() => goToPage(currentPage - 1)}
            aria-label={_(msg`Previous page`)}
          >
            <ChevronLeftIcon className="h-4 w-4" />
          </Button>
          <span className="text-sm text-muted-foreground">
            <Trans>
              Page {currentPage} of {totalPages}
            </Trans>
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={currentPage >= totalPages || recordsQuery.isFetching}
            onClick={() => goToPage(currentPage + 1)}
            aria-label={_(msg`Next page`)}
          >
            <ChevronRightIcon className="h-4 w-4" />
          </Button>
        </div>
      ) : null}
    </div>
  );
};
