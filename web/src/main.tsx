import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { SERVICE_WORKER_PATH } from "./sw/precache.js";
// The generated colours first: theme.css is written in terms of them.
import "./design/tokens.css";
import "./theme.css";

// Lets a copy on a phone's home screen start with no signal (ADR 0021). Built
// output only: `vite dev` has no worker file, and one left registered on
// localhost would keep serving an old build over the dev server.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    // A browser that refuses (private mode, an old one) just runs as before.
    void navigator.serviceWorker.register(SERVICE_WORKER_PATH).catch(() => {});
  });
}

const root = document.getElementById("root");
if (root === null) throw new Error("no #root element in index.html");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
