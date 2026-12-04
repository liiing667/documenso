import { AppError, AppErrorCode } from '@documenso/lib/errors/app-error';
import type { TBulkSendImportRowDto } from '@documenso/lib/server-only/template/bulk-send/bulk-send-import.types';
import type {
  TBulkSendCsvError,
  TBulkSendCsvStructuralError,
} from '@documenso/lib/server-only/template/validate-bulk-send-csv';
import { formatDocumentsPath } from '@documenso/lib/utils/teams';
import { trpc } from '@documenso/trpc/react';
import { Alert, AlertDescription } from '@documenso/ui/primitives/alert';
import { Badge } from '@documenso/ui/primitives/badge';
import { Button } from '@documenso/ui/primitives/button';
import { Checkbox } from '@documenso/ui/primitives/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@documenso/ui/primitives/dialog';
import { Form, FormControl, FormField, FormItem } from '@documenso/ui/primitives/form/form';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@documenso/ui/primitives/table';
import { useToast } from '@documenso/ui/primitives/use-toast';
import { zodResolver } from '@hookform/resolvers/zod';
import { msg } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Plural, Trans } from '@lingui/react/macro';
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ExternalLinkIcon,
  File as FileIcon,
  Loader2Icon,
  RefreshCwIcon,
  Upload as UploadIcon,
  X as XIcon,
} from 'lucide-react';
import { Link } from 'react-router';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { match } from 'ts-pattern';
import { z } from 'zod';

import { useCurrentTeam } from '~/providers/team';

const ZBulkSendFormSchema = z.object({
  file: z.instanceof(File),
  sendImmediately: z.boolean().default(false),
});

type TBulkSendFormSchema = z.infer<typeof ZBulkSendFormSchema>;

type TBulkSendValidationError = TBulkSendCsvError | { type: 'UPLOAD_ERROR'; code: string };

type TBulkSendRetryError =
  | TBulkSendCsvStructuralError
  | { type: 'RETRY_CSV_ROW_COUNT_MISMATCH'; expectedRows: number; actualRows: number }
  | { type: 'UPLOAD_ERROR'; code: string };

export type TemplateBulkSendDialogProps = {
  templateId: number;
  recipients: Array<{ email: string; name?: string | null }>;
  trigger?: React.ReactNode;
  onSuccess?: () => void;
};

const isImportSettled = (status: string | undefined): boolean =>
  status === 'COMPLETED' || status === 'PARTIAL' || status === 'FAILED';

const getRowRecipientDisplay = (
  row: TBulkSendImportRowDto,
  recipients: TemplateBulkSendDialogProps['recipients'],
) =>
  recipients.map((recipient, index) => {
    const email = row.data[`recipient_${index + 1}_email`] || recipient.email;
    const name = row.data[`recipient_${index + 1}_name`] || recipient.name || '';

    return { email, name };
  });

const BulkSendRowStatusBadge = ({ row }: { row: TBulkSendImportRowDto }) => {
  if (row.status === 'SUCCESS') {
    return (
      <Badge variant="default" size="small">
        <CheckCircle2Icon className="mr-1 h-3 w-3" />
        <Trans>Created</Trans>
      </Badge>
    );
  }

  if (row.status === 'FAILED') {
    return (
      <Badge variant="destructive" size="small">
        <AlertTriangleIcon className="mr-1 h-3 w-3" />
        <Trans>Failed</Trans>
      </Badge>
    );
  }

  return (
    <Badge variant="warning" size="small">
      <Loader2Icon className="mr-1 h-3 w-3 animate-spin" />
      <Trans>Processing</Trans>
    </Badge>
  );
};

const BulkSendCsvStructuralErrorAlert = ({ error }: { error: TBulkSendValidationError }) => (
  <Alert variant="destructive">
    <AlertDescription className="max-h-32 overflow-y-auto">
      {match(error)
        .with({ type: 'PARSE_ERROR' }, () => (
          <Trans>The CSV could not be parsed. Please check the file format and try again.</Trans>
        ))
        .with({ type: 'EMPTY' }, () => (
          <Trans>
            The CSV does not contain any rows. Please add at least one row of recipient details.
          </Trans>
        ))
        .with({ type: 'ROW_LIMIT_EXCEEDED' }, ({ rowCount, maxRows }) => (
          <>
            <Plural value={rowCount} one="The CSV contains # row." other="The CSV contains # rows." />{' '}
            <Plural
              value={maxRows}
              one="A maximum of # row is allowed per upload."
              other="A maximum of # rows is allowed per upload."
            />
          </>
        ))
        .with({ type: 'MISSING_COLUMNS' }, ({ missingColumns }) => (
          <>
            <Trans>
              The CSV is missing the following required columns. Please download the template CSV for the correct
              format.
            </Trans>

            <ul className="mt-1 list-inside list-disc">
              {missingColumns.map((column) => (
                <li key={column} className="font-mono">
                  {column}
                </li>
              ))}
            </ul>
          </>
        ))
        .with({ type: 'INVALID_RECIPIENTS' }, ({ rowErrors }) => (
          <>
            <Trans>The CSV contains invalid recipient emails. Please fix the following rows:</Trans>

            <ul className="mt-1 list-inside list-disc">
              {rowErrors.map((rowError, index) => (
                <li key={index}>
                  <Trans>
                    Row {rowError.row}: <span className="font-mono">{rowError.column}</span> must be a valid
                    email or empty
                  </Trans>
                </li>
              ))}
            </ul>
          </>
        ))
        .with({ type: 'UPLOAD_ERROR' }, ({ code }) =>
          code === AppErrorCode.LIMIT_EXCEEDED ? (
            <Trans>The CSV exceeds the maximum file size.</Trans>
          ) : (
            <Trans>Failed to upload CSV. Please check the file format and try again.</Trans>
          ),
        )
        .exhaustive()}
    </AlertDescription>
  </Alert>
);

export const TemplateBulkSendDialog = ({ templateId, recipients, trigger, onSuccess }: TemplateBulkSendDialogProps) => {
  const { _ } = useLingui();
  const { toast } = useToast();

  const team = useCurrentTeam();

  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'upload' | 'results'>('upload');
  const [validationError, setValidationError] = useState<TBulkSendValidationError | null>(null);

  const [importId, setImportId] = useState<string | null>(null);
  const [retryFile, setRetryFile] = useState<File | null>(null);
  const [retryError, setRetryError] = useState<TBulkSendRetryError | null>(null);

  const form = useForm<TBulkSendFormSchema>({
    resolver: zodResolver(ZBulkSendFormSchema),
    defaultValues: {
      sendImmediately: false,
    },
  });

  const { mutateAsync: uploadBulkSend } = trpc.template.uploadBulkSend.useMutation();
  const { mutateAsync: retryBulkSend, isPending: isRetrying } = trpc.template.retryBulkSendImport.useMutation();

  const importQuery = trpc.template.getBulkSendImport.useQuery(
    {
      importId: importId ?? '',
      teamId: team.id,
    },
    {
      enabled: Boolean(importId),
      refetchInterval: (query) => (isImportSettled(query.state.data?.status) ? false : 1000),
    },
  );

  const importData = importQuery.data;
  const rows = importData?.rows ?? [];
  const failedRows = rows.filter((row) => row.status === 'FAILED');
  const succeededRows = rows.filter((row) => row.status === 'SUCCESS');
  const isProcessing = importData?.status === 'PROCESSING';

  const resetDialogState = () => {
    setView('upload');
    setValidationError(null);
    setImportId(null);
    setRetryFile(null);
    setRetryError(null);
    form.reset();
  };

  const onOpenChange = (value: boolean) => {
    if (form.formState.isSubmitting || isRetrying) {
      return;
    }

    setOpen(value);

    if (!value) {
      resetDialogState();
    }
  };

  const onDownloadTemplate = () => {
    const headers = recipients.flatMap((_, index) => [`recipient_${index + 1}_email`, `recipient_${index + 1}_name`]);

    const exampleRow = recipients.flatMap((recipient) => [recipient.email, recipient.name || '']);

    const csv = [headers.join(','), exampleRow.join(',')].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = window.URL.createObjectURL(blob);

    const a = Object.assign(document.createElement('a'), {
      href: url,
      download: 'template.csv',
    });

    a.click();

    window.URL.revokeObjectURL(url);
  };

  const onSubmit = async (values: TBulkSendFormSchema) => {
    setValidationError(null);

    try {
      const csv = await values.file.text();

      const result = await uploadBulkSend({
        templateId,
        teamId: team.id,
        csv,
        sendImmediately: values.sendImmediately,
      });

      if (!result.success) {
        setValidationError(result.error);

        return;
      }

      setImportId(result.importId);
      setView('results');

      toast({
        title: _(msg`Success`),
        description: _(msg`Your bulk send has been initiated. You will receive an email notification upon completion.`),
      });

      onSuccess?.();
    } catch (err) {
      console.error(err);

      const error = AppError.parseError(err);

      setValidationError({ type: 'UPLOAD_ERROR', code: error.code });
    }
  };

  const onRetryFailedRows = async () => {
    if (!importId) {
      return;
    }

    setRetryError(null);

    try {
      const csv = retryFile ? await retryFile.text() : undefined;

      const result = await retryBulkSend({
        importId,
        teamId: team.id,
        csv,
      });

      if (!result.success) {
        setRetryError(result.error);

        return;
      }

      setRetryFile(null);

      toast({
        title: _(msg`Retry started`),
        description: result.hasPendingRows
          ? _(msg`Only the failed rows are being retried under the same import.`)
          : _(msg`No failed rows could be retried. Correct the CSV and try again.`),
      });

      await importQuery.refetch();
    } catch (err) {
      console.error(err);

      const error = AppError.parseError(err);

      setRetryError({ type: 'UPLOAD_ERROR', code: error.code });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        {trigger ?? (
          <Button variant="outline" className="shrink-0" size="sm">
            <UploadIcon className="mr-2 h-4 w-4" />
            <Trans>Bulk Send via CSV</Trans>
          </Button>
        )}
      </DialogTrigger>

      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            <Trans>Bulk Send Template via CSV</Trans>
          </DialogTitle>

          <DialogDescription>
            <Trans>
              Upload a CSV file to create multiple documents from this template. Each row represents one document with
              its recipient details.
            </Trans>
          </DialogDescription>
        </DialogHeader>

        {view === 'upload' && (
          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="flex flex-col gap-y-4">
              <div className="rounded-lg border bg-muted/70 p-4">
                <h3 className="font-medium text-sm">
                  <Trans>CSV Structure</Trans>
                </h3>

                <p className="mt-1 text-muted-foreground text-sm">
                  <Trans>
                    For each recipient, provide their email (required) and name (optional) in separate columns. Download
                    the template CSV below for the correct format.
                  </Trans>
                </p>

                <p className="mt-4 text-sm">
                  <Trans>Current recipients:</Trans>
                </p>

                <ul className="mt-2 list-inside list-disc text-muted-foreground text-sm">
                  {recipients.map((recipient, index) => (
                    <li key={index}>{recipient.name ? `${recipient.name} (${recipient.email})` : recipient.email}</li>
                  ))}
                </ul>
              </div>

              <div className="flex flex-col gap-y-2">
                <Button onClick={onDownloadTemplate} variant="outline" type="button">
                  <Trans>Download Template CSV</Trans>
                </Button>

                <p className="text-muted-foreground text-xs">
                  <Trans>Pre-formatted CSV template with example data.</Trans>
                </p>
              </div>

              <FormField
                control={form.control}
                name="file"
                render={({ field: { onChange, value }, fieldState: { error } }) => (
                  <FormItem>
                    <FormControl>
                      {!value ? (
                        <Button asChild variant="outline" className="w-full">
                          <label className="cursor-pointer">
                            <input
                              type="file"
                              accept=".csv"
                              className="hidden"
                              onChange={(e) => {
                                const file = e.target.files?.[0];

                                if (file) {
                                  setValidationError(null);

                                  onChange(file);
                                }
                              }}
                              disabled={form.formState.isSubmitting}
                            />
                            <UploadIcon className="mr-2 h-4 w-4" />
                            <Trans>Upload CSV</Trans>
                          </label>
                        </Button>
                      ) : (
                        <div className="flex h-10 items-center rounded-md border px-3">
                          <div className="flex flex-1 items-center gap-2">
                            <FileIcon className="h-4 w-4 text-muted-foreground" />
                            <span className="flex-1 truncate text-sm">{value.name}</span>
                          </div>

                          <Button
                            type="button"
                            variant="link"
                            className="p-0 text-destructive text-xs hover:text-destructive"
                            onClick={() => {
                              setValidationError(null);

                              form.resetField('file');
                            }}
                            disabled={form.formState.isSubmitting}
                          >
                            <XIcon className="h-4 w-4" />
                            <span className="sr-only">
                              <Trans>Remove</Trans>
                            </span>
                          </Button>
                        </div>
                      )}
                    </FormControl>

                    {error && <p className="text-destructive text-sm">{error.message}</p>}

                    <p className="text-muted-foreground text-xs">
                      <Trans>
                        Maximum file size: 4MB. Maximum 100 rows per upload. Blank values will use template defaults.
                      </Trans>
                    </p>
                  </FormItem>
                )}
              />

              {validationError !== null && <BulkSendCsvStructuralErrorAlert error={validationError} />}

              <FormField
                control={form.control}
                name="sendImmediately"
                render={({ field }) => (
                  <FormItem className="flex items-center space-x-2">
                    <FormControl>
                      <div className="flex items-center">
                        <Checkbox id="send-immediately" checked={field.value} onCheckedChange={field.onChange} />

                        <label
                          htmlFor="send-immediately"
                          className="ml-2 flex items-center text-muted-foreground text-sm"
                        >
                          <Trans>Send documents to recipients immediately</Trans>
                        </label>
                      </div>
                    </FormControl>
                  </FormItem>
                )}
              />

              <DialogFooter className="mt-4">
                <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={form.formState.isSubmitting} type="button">
                  <Trans>Cancel</Trans>
                </Button>

                <Button type="submit" loading={form.formState.isSubmitting}>
                  <Trans>Upload and Process</Trans>
                </Button>
              </DialogFooter>
            </form>
          </Form>
        )}

        {view === 'results' && !importData && (
          <div className="flex items-center justify-center py-16" data-testid="bulk-send-loading">
            <Loader2Icon className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        )}

        {view === 'results' && importData && (
          <div className="flex flex-col gap-y-4" data-testid="bulk-send-results">
            <div className="flex flex-wrap items-center gap-2" data-testid="bulk-send-summary">
              <Badge variant="default" size="default">
                <CheckCircle2Icon className="mr-1 h-3.5 w-3.5" />
                <Trans>
                  {succeededRows.length} of {importData.totalRows} rows created
                </Trans>
              </Badge>

              {failedRows.length > 0 && (
                <Badge variant="destructive" size="default">
                  <AlertTriangleIcon className="mr-1 h-3.5 w-3.5" />
                  <Trans>{failedRows.length} rows failed</Trans>
                </Badge>
              )}

              {isProcessing && (
                <Badge variant="warning" size="default">
                  <Loader2Icon className="mr-1 h-3.5 w-3.5 animate-spin" />
                  <Trans>Processing rows…</Trans>
                </Badge>
              )}
            </div>

            <div className="max-h-[42vh] overflow-auto rounded-md border">
              <Table data-testid="bulk-send-row-results-table">
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-16">
                      <Trans>Row</Trans>
                    </TableHead>
                    <TableHead>
                      <Trans>Recipient</Trans>
                    </TableHead>
                    <TableHead className="w-28">
                      <Trans>Status</Trans>
                    </TableHead>
                    <TableHead>
                      <Trans>Details</Trans>
                    </TableHead>
                    <TableHead className="w-24" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row) => {
                    const rowRecipients = getRowRecipientDisplay(row, recipients);
                    const primaryRecipient = rowRecipients[0];

                    return (
                      <TableRow key={row.id} data-testid={`bulk-send-import-row-${row.rowNumber}`}>
                        <TableCell className="font-mono text-sm">{row.rowNumber}</TableCell>
                        <TableCell>
                          <div className="flex flex-col">
                            <span className="text-sm">{primaryRecipient?.name || primaryRecipient?.email}</span>
                            <span className="text-muted-foreground text-xs">{primaryRecipient?.email}</span>
                            {rowRecipients.length > 1 && (
                              <span className="text-muted-foreground text-xs">
                                <Trans>+{rowRecipients.length - 1} more recipient(s)</Trans>
                              </span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <BulkSendRowStatusBadge row={row} />
                        </TableCell>
                        <TableCell className="max-w-xs">
                          {row.status === 'FAILED' && row.errorMessage ? (
                            <span className="text-destructive text-xs">{row.errorMessage}</span>
                          ) : row.status === 'SUCCESS' ? (
                            <span className="text-muted-foreground text-xs">
                              <Trans>Draft document created</Trans>
                            </span>
                          ) : (
                            <span className="text-muted-foreground text-xs">—</span>
                          )}
                        </TableCell>
                        <TableCell>
                          {row.status === 'SUCCESS' && row.envelopeId && team?.url ? (
                            <Button asChild variant="link" className="h-auto p-0 text-xs">
                              <Link to={`${formatDocumentsPath(team.url)}/${row.envelopeId}`}>
                                <ExternalLinkIcon className="mr-1 h-3 w-3" />
                                <Trans>Open draft</Trans>
                              </Link>
                            </Button>
                          ) : null}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>

            {failedRows.length > 0 && (
              <div className="flex flex-col gap-y-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4" data-testid="bulk-send-failed-rows-panel">
                <h3 className="font-medium text-sm">
                  <Trans>Failed rows</Trans>
                </h3>

                <div className="max-h-32 overflow-auto rounded-md border">
                  <Table data-testid="bulk-send-failed-rows-table">
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-16">
                          <Trans>Row</Trans>
                        </TableHead>
                        <TableHead className="w-48">
                          <Trans>Column</Trans>
                        </TableHead>
                        <TableHead>
                          <Trans>Error</Trans>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {failedRows.map((row) => (
                        <TableRow key={row.id} data-testid={`bulk-send-failed-row-${row.rowNumber}`}>
                          <TableCell className="font-mono text-sm">{row.rowNumber}</TableCell>
                          <TableCell className="font-mono text-xs">{row.column ?? '—'}</TableCell>
                          <TableCell className="text-destructive text-xs">{row.errorMessage ?? 'Unknown error'}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>

                <p className="text-muted-foreground text-xs">
                  <Trans>
                    Fix the failed rows in your CSV (keeping the same row order), upload the corrected file below, and
                    retry. Only the failed rows are processed again under this same import; successful rows are not
                    duplicated.
                  </Trans>
                </p>

                <div className="flex flex-col gap-y-2">
                  <label
                    htmlFor="bulk-send-retry-csv"
                    className="cursor-pointer rounded-md border border-dashed px-3 py-2 text-center text-sm hover:bg-muted/50"
                  >
                    <input
                      id="bulk-send-retry-csv"
                      type="file"
                      accept=".csv"
                      className="hidden"
                      data-testid="bulk-send-retry-csv-input"
                      disabled={isRetrying || isProcessing}
                      onChange={(e) => {
                        const file = e.target.files?.[0] ?? null;

                        setRetryFile(file);
                        setRetryError(null);
                      }}
                    />
                    {retryFile ? (
                      <span className="flex items-center justify-center gap-2">
                        <FileIcon className="h-4 w-4 text-muted-foreground" />
                        <span className="truncate">{retryFile.name}</span>
                        <button
                          type="button"
                          className="text-destructive text-xs hover:text-destructive"
                          onClick={(event) => {
                            event.preventDefault();
                            setRetryFile(null);

                            const input = document.getElementById('bulk-send-retry-csv') as HTMLInputElement | null;

                            if (input) {
                              input.value = '';
                            }
                          }}
                        >
                          <XIcon className="h-3.5 w-3.5" />
                        </button>
                      </span>
                    ) : (
                      <span className="flex items-center justify-center gap-2 text-muted-foreground">
                        <UploadIcon className="h-4 w-4" />
                        <Trans>Upload corrected CSV (optional)</Trans>
                      </span>
                    )}
                  </label>

                  {retryError !== null && (
                    <Alert variant="destructive">
                      <AlertDescription className="max-h-32 overflow-y-auto">
                        {match(retryError)
                          .with({ type: 'RETRY_CSV_ROW_COUNT_MISMATCH' }, ({ expectedRows, actualRows }) => (
                            <Trans>
                              The corrected CSV has {actualRows} rows but this import has {expectedRows} rows. Upload the
                              full corrected CSV with the same number of rows.
                            </Trans>
                          ))
                          .with({ type: 'PARSE_ERROR' }, () => (
                            <Trans>The corrected CSV could not be parsed. Please check the file format.</Trans>
                          ))
                          .with({ type: 'EMPTY' }, () => (
                            <Trans>The corrected CSV does not contain any rows.</Trans>
                          ))
                          .with({ type: 'ROW_LIMIT_EXCEEDED' }, ({ rowCount, maxRows }) => (
                            <Trans>
                              The corrected CSV contains {rowCount} rows; the maximum is {maxRows}.
                            </Trans>
                          ))
                          .with({ type: 'MISSING_COLUMNS' }, ({ missingColumns }) => (
                            <>
                              <Trans>The corrected CSV is missing required columns:</Trans>
                              <ul className="mt-1 list-inside list-disc">
                                {missingColumns.map((column) => (
                                  <li key={column} className="font-mono">
                                    {column}
                                  </li>
                                ))}
                              </ul>
                            </>
                          ))
                          .with({ type: 'UPLOAD_ERROR' }, ({ code }) =>
                            code === AppErrorCode.LIMIT_EXCEEDED ? (
                              <Trans>The CSV exceeds the maximum file size.</Trans>
                            ) : (
                              <Trans>Failed to retry the failed rows. Please try again.</Trans>
                            ),
                          )
                          .exhaustive()}
                      </AlertDescription>
                    </Alert>
                  )}

                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        resetDialogState();
                      }}
                      disabled={isRetrying}
                    >
                      <Trans>Upload another CSV</Trans>
                    </Button>

                    <Button
                      type="button"
                      onClick={onRetryFailedRows}
                      loading={isRetrying}
                      disabled={isProcessing}
                      data-testid="bulk-send-retry-button"
                    >
                      <RefreshCwIcon className="mr-2 h-4 w-4" />
                      <Trans>Retry Failed Rows</Trans>
                    </Button>
                  </div>
                </div>
              </div>
            )}

            <DialogFooter>
              <Button
                variant="secondary"
                type="button"
                onClick={() => onOpenChange(false)}
                disabled={isRetrying}
              >
                <Trans>Done</Trans>
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};
