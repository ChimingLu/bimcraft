/* SPDX-License-Identifier: Apache-2.0 */
/* i18n-ignore-file — messages are read by the assistant program, not shown to the person (AGENTS-SPEC §5). */
/**
 * preview-rollback.js — takes back what a preview of an edit tool made (AI-CONNECT-SPEC § 2.3). An edit tool is previewed, or suggested, by running it and
 * undoing it. What it made is read from the editor's own change list, not from the tool's answer: no step, one, several, or some before it threw.
 *
 *   const pr = previewRollback({ ed, undo, redo, settle, refresh, selection, select })
 *     ed() → the open model's IfcEditor or null · undo() / redo(): the window's own, one step · settle(): the model has reloaded · refresh(): draw the buttons again
 *     selection() → the keys of what is picked · select(keys)
 *   control.configure({ rollback: pr })      control.tool(pr.inTurn(def))
 *
 * The person may work while a preview runs (the model reloads meanwhile): only steps labelled "Assistant: …" that were not there before are the preview's.
 * Steps of theirs on top of those are undone with them and done again. Their redo entries come back, unless they made a new step, and what they had picked
 * (the window's undo drops it) is picked again.
 * inTurn: edit tools run one after another, so that an edit made for real is never taken for a part of a preview that overlaps it.
 */
import { ToolError } from './host.js';

const PREFIX = 'Assistant: ';
const PATIENCE = 60000;   // ms: the window refuses undo while it opens or saves a file, or an item is being placed

export function previewRollback({ ed, undo, redo, settle = async () => {}, refresh = () => {}, selection = () => [], select = () => {}, patience = PATIENCE }) {
  let last = Promise.resolve(), holder = null;
  const picks = () => [...(selection() || [])];
  /** Wait for the edit before this one. → what ends the turn. */
  const turn = async (ctx) => {
    const before = last;
    let end;
    last = new Promise((r) => { end = r; });
    await before;
    holder = ctx;
    return () => { holder = null; end(); };
  };

  async function takeBack({ e, had, redone, picked }) {
    await settle();
    if (!e) return;
    const ours = (c) => !had.has(c) && String(c.label || '').startsWith(PREFIX);
    if (![...e.changes, ...e.undone].some(ours)) return;   // the tool changed nothing
    const at = e.changes.findIndex(ours), theirs = at < 0 ? [] : e.changes.slice(at).filter((c) => !ours(c)).reverse();
    const since = e.undone.filter((c) => !ours(c));   // what the person undid meanwhile
    const now = picks(), keep = now.some((k) => !picked.includes(k)) ? now : picked;   // they picked something else meanwhile, or not
    const t0 = Date.now();
    while (at >= 0 && e.changes.length > at) {
      const n = e.changes.length;
      if (ed() === e) { await undo(); await settle(); }
      if (e.changes.length < n) continue;
      if (ed() !== e || Date.now() - t0 > patience) throw new ToolError('conflict', 'The preview could not be taken back: "' + e.changes[at].label + '" is still in the model.', { next: ['Tell the person, and ask them to undo that step.'] });
      await new Promise((r) => { setTimeout(r, 100); });
    }
    e.undone = [...(theirs.length ? [] : redone), ...since, ...theirs];
    for (let k = theirs.length; k > 0; k--) {
      const n = e.undone.length;
      await redo(); await settle();
      if (e.undone.length >= n) break;   // it needed what the preview made: it stays in their redo list
    }
    refresh();
    if (keep.length && String(picks()) !== String(keep)) select(keep);
  }

  return {
    begin: async (ctx) => {
      const end = await turn(ctx);
      try {
        await settle();
        const e = ed();
        return { end, e, had: new Set(e ? [...e.changes, ...e.undone] : []), redone: e ? e.undone.slice() : [], picked: picks() };
      } catch (err) { end(); throw err; }   // no preview, no rollback() to end the turn
    },
    rollback: async (token) => { try { await takeBack(token); } finally { token.end(); } },
    inTurn: (def) => (def.group !== 'edit' ? def : { ...def, run: async (a, ctx) => {
      if (ctx && ctx === holder) return def.run(a, ctx);   // inside its own preview
      const end = await turn(ctx);
      try { return await def.run(a, ctx); } finally { end(); }
    } }),
  };
}
