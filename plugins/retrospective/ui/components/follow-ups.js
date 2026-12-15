import { propose } from "../bridge/actions.js";
import { ui } from "../bridge/state.js";
import { OR_STORE } from "../constants/board.js";
import { bag } from "../utils/bag.js";
import { el, setText, sync } from "../utils/dom.js";
import { idsOf, short } from "../utils/text.js";
import { forgetMissing } from "../features/render.js";

const CARRY_LIMIT = 30;
const followUpCapacity = el("p", { class: "fine", "data-room-edit": "" });
const followUpList = el("ul", { class: "action-list" });
const followUpRows = bag();
export const followUps = el("section", { class: "follow-ups", "aria-labelledby": "follow-ups-title" }, [
  el("h3", { id: "follow-ups-title", text: "From last retro" }),
  followUpCapacity,
  followUpList,
]);
followUps.hidden = true;

function followUpChoice(id, status, label) {
  const control = el("button", { type: "button", class: "btn btn-quiet btn-small", text: label });
  control.addEventListener("click", function () {
    if (control.getAttribute("aria-pressed") === "true") return;
    propose("set-follow-up", { actionId: id, status: status }, {
      landed: function (board) {
        return board.fromLastRetro.some(function (item) {
          return item.id === id && item.status === status;
        });
      },
      unsure: "Could not confirm the follow-up decision.",
      refused: {
        "not-found": "That action is no longer available from the last retro.",
        forbidden: "Only space members can decide what to do with actions from the last retro.",
        conflict: "You can carry up to " + CARRY_LIMIT + " actions. Mark a carried action done to free a slot." + OR_STORE,
      },
    });
  });
  return control;
}

function buildFollowUp(item) {
  const row = {
    text: el("p", { class: "action-text", dir: "auto" }),
    owner: el("p", { class: "fine", dir: "auto" }),
    status: el("p", { class: "fine follow-up-status" }),
    done: followUpChoice(item.id, "done", "Mark done"),
    carry: followUpChoice(item.id, "carry", "Carry again"),
  };
  row.el = el("li", { class: "action follow-up" }, [
    row.text,
    row.owner,
    row.status,
    el("div", { class: "row", "data-room-edit": "" }, [row.done, row.carry]),
  ]);
  return row;
}

export function patchFollowUps() {
  const items = ui.board.fromLastRetro;
  followUps.hidden = items.length === 0;
  followUpCapacity.hidden = items.length <= CARRY_LIMIT;
  if (!followUpCapacity.hidden) {
    setText(followUpCapacity, "All " + items.length + " actions are shown. You can carry up to " + CARRY_LIMIT + ". Mark a carried action done to free a slot.");
  }
  forgetMissing(followUpRows, idsOf(items));
  sync(followUpList, items.map(function (item) {
    const row = followUpRows[item.id] || (followUpRows[item.id] = buildFollowUp(item));
    setText(row.text, item.text);
    setText(row.owner, item.owner || "Unassigned");
    setText(row.status, item.status === "done" ? "Done" : item.status === "carry" ? "Will carry again" : "");
    row.status.hidden = item.status === "open";
    row.done.setAttribute("aria-label", "Mark done: " + short(item.text));
    row.carry.setAttribute("aria-label", "Carry again: " + short(item.text));
    row.done.setAttribute("aria-pressed", item.status === "done" ? "true" : "false");
    row.carry.setAttribute("aria-pressed", item.status === "carry" ? "true" : "false");
    return row.el;
  }));
}
