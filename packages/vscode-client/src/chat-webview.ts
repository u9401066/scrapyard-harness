// SPDX-License-Identifier: Apache-2.0
// Bundle both surfaces in the existing VSIX entry. Only the chat surface
// installs editor actions and composer listeners.
import "@scrapyard/client/presentation.css";

if (document.getElementById("improvement")) {
  void import("./chat-improvement-webview.js");
} else {
  void import("./chat-transcript.js");
}
