// Under the composer while the sign-in its messages would run on is signed out (U2): what's wrong,
// and the sign-in itself, instead of a reason to go and find it in Settings.
import type { EntityOf } from "@mythra/client";
import { isSignedOut, signInName, useSignIn } from "../signin/signin.ts";
import { Button } from "../ui/Button.tsx";
import { accountOf } from "./accounts.ts";
import { Note } from "./parts.tsx";

type Provider = EntityOf<"provider">;

export function signedOut(provider: Provider | undefined, chosen: string | undefined): boolean {
  return (
    provider?.capabilities.signIn === true && isSignedOut(provider, accountOf(provider, chosen).id)
  );
}

export function SignedOutNote({
  provider,
  account,
  queues,
}: {
  provider: Provider;
  /** The binding's account; absent: the provider's default. */
  account: string | undefined;
  /** What's sent meanwhile waits, in a thread. */
  queues?: boolean;
}) {
  const { allowed, signIn } = useSignIn(provider);
  const { id } = accountOf(provider, account);
  return (
    <Note
      actions={
        <Button size="sm" disabled={!allowed} onClick={() => signIn(id)}>
          Sign in
        </Button>
      }
    >
      {signInName(provider, id)} is signed out.
      {queues && " Messages wait in the queue until you sign in."}
    </Note>
  );
}
