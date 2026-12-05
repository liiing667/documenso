import { getSession } from '@documenso/auth/server/lib/utils/get-session';
import { getEnvelopeById } from '@documenso/lib/server-only/envelope/get-envelope-by-id';
import { getTeamByUrl } from '@documenso/lib/server-only/team/get-team';
import { formatDocumentsPath } from '@documenso/lib/utils/teams';
import { Card } from '@documenso/ui/primitives/card';
import { Trans } from '@lingui/react/macro';
import { EnvelopeType } from '@prisma/client';
import { ChevronLeft } from 'lucide-react';
import { Link } from 'react-router';

import { SigningReminderRecordsTable } from '~/components/tables/signing-reminder-records-table';

import type { Route } from './+types/documents.$id.reminders';

export async function loader({ params, request }: Route.LoaderArgs) {
  const { id, teamUrl } = params;

  if (!id || !teamUrl) {
    throw new Response('Not Found', { status: 404 });
  }

  const { user } = await getSession(request);

  const team = await getTeamByUrl({
    userId: user.id,
    teamUrl,
  });

  const envelope = await getEnvelopeById({
    id: {
      type: 'envelopeId',
      id,
    },
    type: EnvelopeType.DOCUMENT,
    userId: user.id,
    teamId: team.id,
  }).catch(() => null);

  if (!envelope) {
    throw new Response('Not Found', { status: 404 });
  }

  return {
    documentRootPath: formatDocumentsPath(team.url),
    envelope: {
      id: envelope.id,
      title: envelope.title,
    },
  };
}

export default function DocumentRemindersPage({ loaderData }: Route.ComponentProps) {
  const { documentRootPath, envelope } = loaderData;

  return (
    <div className="mx-auto -mt-4 w-full max-w-screen-xl px-4 md:px-8">
      <Link to={`${documentRootPath}/${envelope.id}`} className="flex items-center text-documenso-700 hover:opacity-80">
        <ChevronLeft className="mr-2 inline-block h-5 w-5" />
        <Trans>Document</Trans>
      </Link>

      <div className="mt-4 flex flex-col">
        <h1
          className="block max-w-[20rem] truncate font-semibold text-2xl md:max-w-[30rem] md:text-3xl"
          title={envelope.title}
        >
          {envelope.title}
        </h1>
        <p className="mt-1 text-muted-foreground text-sm">
          <Trans>Signing reminder delivery records for this document.</Trans>
        </p>
      </div>

      <section className="mt-6">
        <Card className="p-4" degrees={45} gradient>
          <SigningReminderRecordsTable envelopeId={envelope.id} />
        </Card>
      </section>
    </div>
  );
}
