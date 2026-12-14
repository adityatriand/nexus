import { isTauri } from "@tauri-apps/api/core";
import React from "react";
import ReactDOM from "react-dom/client";
import "./index.css";

const root = ReactDOM.createRoot(document.getElementById("root") as HTMLElement);

// Nexus is desktop-only: keys, files and commands live behind the Rust side, so a plain browser never loads the app
if (isTauri()) {
  import("./App").then(({ default: App }) =>
    root.render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    ),
  );
} else {
  root.render(
    <main className="flex min-h-screen flex-col items-center justify-center gap-3 p-4 text-center">
      <img src="/nexus-mark.svg" alt="" width={64} height={64} />
      <h1 className="font-display text-2xl font-semibold">Nexus</h1>
      <p className="text-muted-foreground">Nexus runs as a desktop app only. Open the installed app.</p>
    </main>,
  );
}
