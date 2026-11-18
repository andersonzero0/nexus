import { Button } from "@heroui/react";
import { Dialog } from "../../shared/ui/dialog";
import { SHORTCUT_HELP } from "./keymap";

/** `?`: every shortcut with what it does and the pointer or menu way to do the same (SC-004). */
export function KeyboardHelp({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} wide title="Keyboard help" onClose={onClose}>
      <p className="mb-3 text-sm text-[var(--nx-ink-2)]">Single-letter keys work when the canvas has focus, not while you are typing. Everything here can also be done with the pointer.</p>
      <table className="w-full text-left text-sm" data-testid="keyboard-help">
        <caption className="sr-only">Keyboard shortcuts</caption>
        <thead>
          <tr>
            <th scope="col" className="pb-1 pr-3">Keys</th>
            <th scope="col" className="pb-1 pr-3">What it does</th>
            <th scope="col" className="pb-1">With the pointer</th>
          </tr>
        </thead>
        <tbody>
          {SHORTCUT_HELP.map((r) => (
            <tr key={`${r.id}:${r.keys}`} className="border-t border-[var(--nx-line)] align-top">
              <td className="py-1 pr-3"><kbd className="[font-family:var(--nx-font-mono)]">{r.keys}</kbd></td>
              <td className="py-1 pr-3">{r.does}</td>
              <td className="py-1">{r.equivalent}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-4 flex justify-end">
        <Button variant="secondary" onPress={onClose}>Close</Button>
      </div>
    </Dialog>
  );
}
