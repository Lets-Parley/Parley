import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { api, errorCode, errorText } from "../lib/api";
import { dropParkedOrgInvite, parkedOrgInvite, parkOrgInvite } from "../lib/invite";
import { clearLinkToken, isFullAccount, readLinkToken } from "../lib/links";
import { orgInvitesApi, orgPath } from "../lib/paths";
import { useToast } from "../lib/ui";
import { DeadEnd } from "../components/DeadEnd";
import { EnrollDeadEnd, EnrollOffer } from "../components/EnrollOffer";
import { buttonLead } from "../components/Modal";
import { NameGate, useAuthMode, useMe } from "../components/NameGate";
import { Pending } from "../components/Pending";

type Org = { slug: string; name: string };

/**
 * Where an org's invite link opens. The token is read once from the fragment,
 * or from the tab's storage after a sign-in, and wiped from both on arrival.
 * It is sent in request bodies only and never put in the query cache.
 */
export function OrgInvitePage() {
  const [token, setToken] = useState(() => readLinkToken() || parkedOrgInvite());
  useEffect(() => {
    // A new link pasted over this page changes only the fragment, so nothing reloads.
    const take = () => {
      const next = readLinkToken();
      clearLinkToken();
      if (next) setToken(next);
    };
    clearLinkToken();
    window.addEventListener("hashchange", take);
    return () => window.removeEventListener("hashchange", take);
  }, []);
  return token ? <Invite key={token} token={token} /> : <EnrollDeadEnd kind="missing" />;
}

function Invite({ token }: { token: string }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const say = useToast();
  const me = useMe();
  const mode = useAuthMode();
  const [org, setOrg] = useState<Org | null>(null);
  const [dead, setDead] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const signedIn = isFullAccount(me.data);
  // A link guest has an identity but no account, so it signs in like anyone else.
  const mustSignIn = mode.data?.mode === "oidc" && me.isSuccess && !signedIn;

  useEffect(() => {
    if (mustSignIn) parkOrgInvite(token);
    else if (signedIn) dropParkedOrgInvite();
  }, [mustSignIn, signedIn, token]);

  // Asks what the invite would do; the server joins nobody on a preview.
  useEffect(() => {
    if (!signedIn) return;
    let live = true;
    api<{ org: Org; member: boolean }>("POST", orgInvitesApi, { token, preview: true }).then(
      (r) => {
        if (!live) return;
        if (r.member) void navigate(orgPath(r.org.slug), { replace: true });
        else setOrg(r.org);
      },
      (e: unknown) => {
        if (!live) return;
        if (errorCode(e) === "enroll_refused") setDead(true);
        else setError(errorText(e));
      },
    );
    return () => {
      live = false;
    };
  }, [signedIn, token, attempt, navigate]);

  async function join() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const r = await api<{ org: Org }>("POST", orgInvitesApi, { token });
      void qc.invalidateQueries({ queryKey: ["my-orgs"] });
      say(`You're in ${r.org.name}`);
      void navigate(orgPath(r.org.slug), { replace: true });
    } catch (e) {
      if (errorCode(e) === "enroll_refused") setDead(true);
      else setError(errorText(e));
      setBusy(false);
    }
  }

  // Without a provider no org takes invites, so there is nothing to sign in for.
  if (dead || mode.data?.mode === "open") return <EnrollDeadEnd kind="dead" />;
  if (org) return <EnrollOffer orgName={org.name} error={error} busy={busy} onJoin={() => void join()} />;
  const failed = error || (me.isLoadingError && errorText(me.error)) || (mode.isLoadingError && errorText(mode.error));
  if (failed) {
    return (
      <DeadEnd title="Couldn't open this invite" why={failed} home={false}>
        <button
          type="button"
          data-lead=""
          className={buttonLead + " mt-2"}
          onClick={() => {
            setError("");
            if (me.error) void me.refetch();
            if (mode.error) void mode.refetch();
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </button>
      </DeadEnd>
    );
  }
  if (mustSignIn) {
    return (
      <NameGate
        signIn={{ title: "Sign in to open your invite", body: "You'll come straight back here, and you'll be asked before you join anything." }}
        onCancel={() => {
          dropParkedOrgInvite();
          void navigate("/");
        }}
      />
    );
  }
  return <Pending>Opening your invite…</Pending>;
}
