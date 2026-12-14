import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { ApiError, api, errorText } from "../lib/api";
import { orgPath, orgsApi } from "../lib/paths";
import { useToast } from "../lib/ui";
import { Modal, buttonLead, buttonQuiet } from "./Modal";

type Field = "name" | "slug" | "claimValue";

/** The slug a name suggests: the org slug pattern, at most 64 characters. */
function slugFrom(name: string): string {
  return name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 64).replace(/-+$/, "");
}

/** Client copy for the refusals the form can name; otherwise the server's text. */
function fieldText(err: unknown, field: Field): string {
  const msg = errorText(err);
  if (err instanceof ApiError && err.status === 409) {
    if (field === "claimValue") return "Another org already uses this claim value.";
    if (field === "slug") return "Another org already uses this slug.";
  }
  return msg.charAt(0).toUpperCase() + msg.slice(1);
}

/**
 * The form for a new org; the creator becomes its first admin. Only the
 * instance operator may set a claim value (withClaim); anyone else's org holds
 * only its creator until the operator gives it one.
 */
export function CreateOrgDialog({ onClose, withClaim = false }: { onClose: () => void; withClaim?: boolean }) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState<string | null>(null);
  const [claim, setClaim] = useState("");
  const [errors, setErrors] = useState<Partial<Record<Field | "form", string>>>({});
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const say = useToast();
  const id = useId();
  const shownSlug = slug ?? slugFrom(name);
  const form = useRef<HTMLFormElement>(null);
  // After a refusal, focus moves to the field it names, or back to Create:
  // the disabled submit button would otherwise drop focus to the page.
  const [refocus, setRefocus] = useState<Field | "form" | null>(null);
  useEffect(() => {
    if (busy || !refocus) return;
    const el = refocus === "form"
      ? form.current?.querySelector<HTMLElement>("button[type=submit]")
      : document.getElementById(`${id}-${refocus}`);
    el?.focus();
    setRefocus(null);
  }, [busy, refocus, id]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const org = await api<{ slug: string; name: string; claimValue: string }>("POST", orgsApi, {
        name: name.trim(),
        slug: shownSlug,
        ...(withClaim && { claimValue: claim }),
      });
      await qc.invalidateQueries({ queryKey: ["my-orgs"] });
      say(org.claimValue
        ? `Created ${org.name}. People whose sign-in carries “${org.claimValue}” join at their next sign-in.`
        : `Created ${org.name}. You're its admin.`);
      onClose();
      void navigate(orgPath(org.slug));
    } catch (err) {
      const field = err instanceof ApiError ? (err.body as { field?: Field } | undefined)?.field : undefined;
      setErrors(field ? { [field]: fieldText(err, field) } : { form: errorText(err) });
      setRefocus(field ?? "form");
      // The menu item is a hint; a refusal means the hint was stale.
      if (err instanceof ApiError && err.status === 403) void qc.invalidateQueries({ queryKey: ["my-orgs"] });
    } finally {
      setBusy(false);
    }
  }

  const needsClaim = !busy && !!name.trim() && !!shownSlug && withClaim && !claim;
  const field = (key: Field, label: string, value: string, set: (v: string) => void, hint: string, extra = {}) => {
    const err = errors[key];
    return (
      <div className="tt-field">
        <label htmlFor={`${id}-${key}`}>{label}</label>
        <input
          id={`${id}-${key}`}
          className="tt-input"
          value={value}
          autoComplete="off"
          aria-invalid={err ? true : undefined}
          aria-describedby={`${err ? `${id}-${key}-err ` : ""}${id}-${key}-hint`}
          onChange={(e) => {
            set(e.target.value);
            setErrors((prev) => ({ ...prev, [key]: undefined, form: undefined }));
          }}
          {...extra}
        />
        {err && <span id={`${id}-${key}-err`} role="alert" className="tt-alert">{err}</span>}
        <span id={`${id}-${key}-hint`} className="tt-hint">{hint}</span>
      </div>
    );
  };

  return (
    <Modal title="New organization" onClose={busy ? undefined : onClose}>
      <p className="tt-hint">You become its first admin.</p>
      <form ref={form} onSubmit={(e) => void submit(e)} data-deck-form="">
        {field("name", "Name", name, setName, "Shown in the org switcher and on every page of the org.", { maxLength: 64 })}
        {field("slug", "Slug", shownSlug, setSlug, shownSlug
          ? `Lowercase letters, digits and hyphens. Address: ${orgPath(shownSlug)}`
          : name.trim()
            ? "This name suggests no slug. Type one: lowercase letters, digits and hyphens."
            : "Lowercase letters, digits and hyphens. It goes in the org's web address.", {
          maxLength: 64,
        })}
        {withClaim && field("claimValue", "Claim value", claim, setClaim, "Required. Everyone whose sign-in carries this exact value joins this org at their next sign-in. It is a group or org name your identity provider sends at sign-in. Case-sensitive.", {
          maxLength: 256,
          required: true,
          spellCheck: false,
          autoCapitalize: "off",
        })}
        {errors.form && <p role="alert" className="tt-alert">{errors.form}</p>}
        {/* A dead button says why, beside it. */}
        {needsClaim && (
          <p id={`${id}-why`} className="text-[13px] text-(color:--tt-ink-soft)">Add a claim value to create the organization.</p>
        )}
        <div data-dialog-foot="">
          <button type="button" className={buttonQuiet} disabled={busy} onClick={onClose}>Cancel</button>
          <button type="submit" data-lead="" className={buttonLead} aria-describedby={needsClaim ? `${id}-why` : undefined} disabled={busy || !name.trim() || !shownSlug || (withClaim && !claim)}>
            Create organization
          </button>
        </div>
      </form>
    </Modal>
  );
}
