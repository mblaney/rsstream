import React from "react"
import ReactDOM from "react-dom/client"
import App from "./App.jsx"
import * as serviceWorkerRegistration from "./serviceWorkerRegistration"

const root = ReactDOM.createRoot(document.getElementById("root"))
root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)

serviceWorkerRegistration.register()

// Asks the browser not to clear stored feeds and media when space runs low.
navigator.storage?.persist?.().catch(console.error)
