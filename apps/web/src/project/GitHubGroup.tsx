// A project's repository on GitHub, in its General settings: how its branch compares and Push to GitHub;
// or, for a project that isn't there yet, Publish to GitHub (`project.publish`): a new repository, private
// unless the user says otherwise, that gets the branch in the project folder.
import type { EntityOf } from "@mythra/client";
import { type ProjectId, repoNameProblem, suggestRepoName } from "@mythra/protocol";
import { useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { useOnce } from "../data/once.ts";
import { useOpenLink } from "../data/openLink.ts";
import { signInNote, useGitHub } from "../github/GitHubSignIn.tsx";
import {
  canPush,
  type ProjectRemote,
  placeOf,
  type Remote,
  remoteWords,
  useProjectRemote,
} from "../github/remote.ts";
import { SignInHere } from "../github/SignInHere.tsx";
import { useCapability } from "../thread-about/data.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { TextField } from "../ui/Field.tsx";
import { NotOpened } from "../ui/NotOpened.tsx";
import { Switch } from "../ui/Switch.tsx";
import { useToast } from "../ui/Toast.tsx";
import layer from "./Layer.module.css";
import { Group, Problem, parts, Row, Rows } from "./parts.tsx";
import { TrustHere } from "./TrustHere.tsx";

type Project = EntityOf<"project">;

export function GitHubGroup({ project }: { project: Project }) {
  const served = useCapability("remotes");
  const shown = served && project.kind === "git" && project.state !== "missing";
  const r = useProjectRemote(shown ? (project.id as ProjectId) : null);
  if (!shown) return null;
  const { data } = r;
  return (
    <Group title="GitHub">
      <Rows>
        {data?.remote && <PushRow r={r} remote={data} />}
        {data && !data.repo && <PublishRow project={project} remote={data} done={r.refresh} />}
        {!data && !r.error && <Row title="Looking at the project's remote…" />}
      </Rows>
      {r.error && <Problem text={r.error} retry={r.refresh} />}
      {r.problem && <Problem text={r.problem} />}
      {r.trust && <TrustHere projectId={project.id as ProjectId} onTrusted={r.trusted} />}
    </Group>
  );
}

function PushRow({ r, remote }: { r: ProjectRemote; remote: Remote }) {
  const toast = useToast();
  const page = useOpenLink();
  const { url } = remote;
  const place = placeOf(remote);
  const push = async () => {
    if (await r.push()) toast({ text: `Pushed ${remote.branch} to ${place}` });
  };
  return (
    <>
      <Row title={remote.repo ?? remote.remote} desc={remoteWords(remote)}>
        {r.signIn && <SignInHere onSignedIn={r.refresh} />}
        {url && (
          <Button size="sm" variant="ghost" disabled={!page.allowed} onClick={() => page.open(url)}>
            Open on GitHub
          </Button>
        )}
        {remote.problem && !r.signIn && (
          <Button size="sm" busy={r.loading} onClick={r.refresh}>
            Try again
          </Button>
        )}
        {canPush(remote) && (
          <Button
            size="sm"
            variant="key"
            busy={r.pushing}
            disabled={!r.allowed || r.pushing || r.loading}
            onClick={() => void push()}
          >
            Push to {place}
          </Button>
        )}
      </Row>
      {url && page.notOpened && (
        <NotOpened url={url} why={page.notOpened} className={parts.notOpened} />
      )}
    </>
  );
}

function PublishRow({
  project,
  remote,
  done,
}: {
  project: Project;
  remote: Remote;
  done: () => void;
}) {
  const github = useGitHub();
  const allowed = useCanCall("project.publish");
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const signedIn = github.status?.state === "signedIn";
  const why = !remote.branch
    ? "The project folder isn't on a branch with a commit yet. Commit something first."
    : signedIn
      ? `Makes a repository for it on @${github.status?.account?.login} and pushes ${remote.branch}.`
      : signInNote(github.status);
  return (
    <>
      <Row title="Not on GitHub yet" desc={why}>
        {remote.branch && !signedIn && <SignInHere />}
        {(signedIn || !remote.branch) && (
          <Button size="sm" disabled={!allowed || !remote.branch} onClick={() => setOpen(true)}>
            Publish to GitHub…
          </Button>
        )}
      </Row>
      {problem && <Problem text={problem} />}
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Publish to GitHub"
        description={`Makes a new repository on @${github.status?.account?.login}, connects this project to it and pushes ${remote.branch} with its history.`}
      >
        {open && (
          <Publish
            project={project}
            close={() => setOpen(false)}
            published={(said) => {
              setProblem(said);
              done();
            }}
          />
        )}
      </Dialog>
    </>
  );
}

const PRIVATE = "Private repository";

function Publish({
  project,
  close,
  published,
}: {
  project: Project;
  close: () => void;
  published: (problem: string | null) => void;
}) {
  const client = useClient();
  const toast = useToast();
  const folder = project.path.split(/[\\/]/).filter(Boolean).pop() ?? project.name;
  const [name, setName] = useState(suggestRepoName(folder));
  const [isPrivate, setPrivate] = useState(true);
  const once = useOnce();
  const problem = repoNameProblem(name.trim());
  const publish = async () => {
    const args = {
      projectId: project.id as ProjectId,
      name: name.trim(),
      private: isPrivate,
    };
    const done = await once.run(() => client.call("project.publish", args));
    if (!done) return;
    const { github } = done.result;
    if (github.state === "notCreated") {
      once.setError(github.problem);
      return;
    }
    published(github.problem);
    if (!github.problem) toast({ text: "Published to GitHub" });
    close();
  };
  return (
    <form
      className={`${layer.fields} ${layer.dialogForm}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (!problem) void publish();
      }}
    >
      <TextField
        data-autofocus=""
        label="Repository name"
        value={name}
        autoComplete="off"
        onChange={(e) => setName(e.target.value)}
        error={problem ?? undefined}
      />
      <Rows>
        <Row
          title={PRIVATE}
          desc={
            isPrivate
              ? "Only you, and people you invite, can see it."
              : "Anyone on the internet can see it, with all of its history."
          }
        >
          <Switch checked={isPrivate} label={PRIVATE} onChange={setPrivate} />
        </Row>
      </Rows>
      {once.error && <Problem text={once.error} />}
      <div className={layer.dialogActions}>
        <Button onClick={close}>Cancel</Button>
        <Button
          variant="key"
          type="submit"
          busy={once.busy}
          disabled={Boolean(problem) || once.busy}
        >
          Publish to GitHub
        </Button>
      </div>
    </form>
  );
}
