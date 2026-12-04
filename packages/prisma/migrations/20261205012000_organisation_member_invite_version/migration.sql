-- Optimistic concurrency version for the organisation invitation lifecycle
-- (accept / decline / revoke). Every existing invite starts at version 0.
ALTER TABLE "OrganisationMemberInvite" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;
