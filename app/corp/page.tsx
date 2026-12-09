import { Suspense } from "react";
import { requireUser } from "@/lib/auth/session";
import { getCorpView } from "@/lib/corp";
import { asServer, asUser, claimRoles } from "@/lib/db";
import { CorpView } from "./view";

// The corp view, for anyone who wants the whole group on one screen. It shows only the
// locations the signed-in person has a role at.
export default function CorpPage({ searchParams }: PageProps<"/corp">) {
  return (
    <Suspense fallback={null}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}

async function Content({ searchParams }: Pick<PageProps<"/corp">, "searchParams">) {
  const demo = (await searchParams).demo === "1";
  const user = await requireUser();
  await asServer((q) => claimRoles(q, user));
  const corp = await asUser(user.id, (q) => getCorpView(q, demo));
  return <CorpView user={user} corp={corp} />;
}
