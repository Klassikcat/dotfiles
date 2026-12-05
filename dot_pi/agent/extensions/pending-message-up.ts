import { CustomEditor, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";

export default function (pi: ExtensionAPI) {
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui" || ctx.ui.getEditorComponent()) return;

    class PendingMessageEditor extends CustomEditor {
      override handleInput(data: string): void {
        // shortcut: Pi's public pending check excludes the compaction queue; Alt+Up still handles it.
        if (matchesKey(data, "up") && !this.isShowingAutocomplete() && ctx.hasPendingMessages()) {
          const dequeue = this.actionHandlers.get("app.message.dequeue");
          if (dequeue) {
            dequeue();
            return;
          }
        }
        super.handleInput(data);
      }
    }

    ctx.ui.setEditorComponent((tui, theme, keybindings) =>
      new PendingMessageEditor(tui, theme, keybindings, { embedWorkingStatus: true }),
    );
  });
}
