import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState, type ReactNode } from "react";
import { inputClass } from "./Modal";

// The #1143 library variants in tabletop.css, each on the ground it is drawn on.

function Specimen({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section style={{ display: "grid", gap: "var(--tt-s2)", maxWidth: 360 }}>
      <h2 className="tt-sub">{name}</h2>
      {children}
    </section>
  );
}

function Fields() {
  return (
    <Specimen name="tt-input tt-input-lg · tt-textarea (inputClass)">
      <label className="tt-field">
        Your name
        <input className={inputClass} placeholder="Carrie Lawson" />
      </label>
      <label className="tt-field">
        Deck
        <select className="tt-select tt-input-lg">
          <option>Fibonacci</option>
          <option>T-shirt</option>
        </select>
      </label>
      <label className="tt-field">
        Message
        <textarea className="tt-input tt-textarea" placeholder="Why they were removed" />
      </label>
    </Specimen>
  );
}

function Menu() {
  return (
    <Specimen name="tt-menu · tt-menu-head · tt-menu-item · tt-menu-foot">
      <div className="tt-menu" role="group" aria-label="Account" style={{ width: 240 }}>
        <a className="tt-menu-item" href="#profile">Your profile</a>
        <p className="tt-menu-head">Org admin</p>
        <a className="tt-menu-item" href="#members">Spaces and members</a>
        <button type="button" className="tt-menu-item" aria-disabled="true">Plugins (admins only)</button>
        <button type="button" className="tt-menu-item tt-menu-item-danger">End room</button>
        <div className="tt-menu-foot">Changes apply to everyone in the room.</div>
      </div>
    </Specimen>
  );
}

function Links() {
  return (
    <Specimen name="tt-link">
      <p className="tt-sub">
        Read the <a className="tt-link" href="#docs">documentation</a> or{" "}
        <button type="button" className="tt-link">start over</button>.
      </p>
    </Specimen>
  );
}

function Buttons() {
  return (
    <Specimen name="tt-btn-sm · tt-btn-row">
      <div style={{ display: "flex", gap: "var(--tt-s2)" }}>
        <button type="button" className="tt-btn tt-btn-quiet tt-btn-sm">Keep it</button>
        <button type="button" className="tt-btn tt-btn-ghost tt-btn-sm">Withdraw</button>
      </div>
      <button type="button" className="tt-btn tt-btn-quiet tt-btn-row">
        <span aria-hidden className="tt-badge">CW</span>
        Carrie Lawson
      </button>
    </Specimen>
  );
}

function Dismiss() {
  return (
    <Specimen name="tt-dismiss (on the felt)">
      <div data-felt="" style={{ display: "flex", gap: "var(--tt-s4)", padding: "var(--tt-s4)", borderRadius: "var(--tt-r-card)", background: "var(--tt-felt)" }}>
        <button type="button" aria-label="Remove Carrie Lawson" className="tt-dismiss touch-hit">
          <span>
            <svg aria-hidden="true" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
              <path d="M3 3l6 6M9 3l-6 6" />
            </svg>
          </span>
        </button>
      </div>
    </Specimen>
  );
}

function CardLinks() {
  return (
    <Specimen name="tt-card tt-card-link">
      <a className="tt-card tt-pad tt-card-link" href="#platform">Platform Team</a>
      <a className="tt-card tt-pad tt-card-link" href="#design" aria-current="page">Design Guild (current)</a>
      <a className="tt-card tt-pad tt-card-link tt-card-row" href="#round">
        <span style={{ flex: 1 }}>Sprint 34 planning</span>
        <span className="tt-badge">Poker</span>
      </a>
    </Specimen>
  );
}

function Checks() {
  return (
    <Specimen name="tt-check">
      <label className="tt-field" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <input type="checkbox" className="tt-check" defaultChecked />
        Publish the split stories
      </label>
      <label className="tt-field" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <input type="checkbox" className="tt-check" />
        I accept these grants
      </label>
      <label className="tt-field" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <input type="radio" name="scope" className="tt-check" defaultChecked />
        This space
      </label>
    </Specimen>
  );
}

function Tabs() {
  const [tab, setTab] = useState("portraits");
  return (
    <Specimen name="tt-tabs with role=tab buttons">
      <div className="tt-tabs" role="tablist" aria-label="Portrait">
        {["portraits", "customize"].map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} style={{ textTransform: "capitalize" }}>
            {t} <span className="tt-tab-count">{t === "portraits" ? 24 : 3}</span>
          </button>
        ))}
      </div>
    </Specimen>
  );
}

function Badges() {
  return (
    <Specimen name="tt-badge-wrap · tt-badge-lg · tt-danger-zone · tt-switch">
      <div style={{ maxWidth: 220 }}>
        <span className="tt-badge tt-badge-go tt-badge-wrap">Saved 5 to Rotate the passcodes on every shared staging host</span>
        <span className="tt-badge tt-badge-go tt-badge-wrap tt-badge-lg" style={{ marginTop: 8 }}>Saved 8 to <span className="font-mono">PLAT-4127</span></span>
      </div>
      <div className="tt-note" style={{ flexDirection: "column", alignItems: "flex-start" }}>
        Connection lost. Voting is paused.
        <button type="button" className="tt-btn tt-btn-quiet">Retry now</button>
      </div>
      <section aria-labelledby="dz" className="tt-danger-zone" style={{ maxWidth: 360 }}>
        <h3 id="dz">Danger zone</h3>
        <button type="button" className="tt-btn tt-btn-quiet" style={{ marginTop: 12 }}>Revoke…</button>
      </section>
      <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <input type="checkbox" role="switch" className="tt-switch" defaultChecked />
        Notification sounds
      </label>
    </Specimen>
  );
}

const meta = {
  title: "Foundations/Library variants",
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div data-world="tabletop" style={{ background: "var(--tt-ground)", minHeight: "100dvh", padding: "var(--tt-s6)", display: "grid", alignContent: "start", gap: "var(--tt-s6)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
const dark = { globals: { theme: "dark" } };

export const Inputs: Story = { render: () => <Fields /> };
export const InputsDark: Story = { ...Inputs, ...dark };
export const MenuRows: Story = { render: () => <Menu /> };
export const MenuRowsDark: Story = { ...MenuRows, ...dark };
export const TextLinks: Story = { render: () => <Links /> };
export const TextLinksDark: Story = { ...TextLinks, ...dark };
export const SmallAndRowButtons: Story = { render: () => <Buttons /> };
export const SmallAndRowButtonsDark: Story = { ...SmallAndRowButtons, ...dark };
export const DismissButton: Story = { render: () => <Dismiss /> };
export const DismissButtonDark: Story = { ...DismissButton, ...dark };
export const CardLinkRows: Story = { render: () => <CardLinks /> };
export const CardLinkRowsDark: Story = { ...CardLinkRows, ...dark };
export const Checkboxes: Story = { render: () => <Checks /> };
export const CheckboxesDark: Story = { ...Checkboxes, ...dark };
export const TabButtons: Story = { render: () => <Tabs /> };
export const TabButtonsDark: Story = { ...TabButtons, ...dark };
export const WrapBadgeDangerZone: Story = { render: () => <Badges /> };
export const WrapBadgeDangerZoneDark: Story = { ...WrapBadgeDangerZone, ...dark };
