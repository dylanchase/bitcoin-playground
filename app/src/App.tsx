import { useState } from "react";
import { TransactionDecoder } from "./TransactionDecoder";

type Section = "explore" | "sandbox";

export function App() {
  const [section, setSection] = useState<Section>("explore");

  return (
    <div className="shell">
      <header>
        <h1>Bitcoin Playground</h1>
        <nav>
          <button aria-pressed={section === "explore"} onClick={() => setSection("explore")}>
            Explore
          </button>
          <button aria-pressed={section === "sandbox"} onClick={() => setSection("sandbox")}>
            Sandbox
          </button>
        </nav>
      </header>

      <main>
        {section === "explore" ? (
          <TransactionDecoder />
        ) : (
          <section>
            <h2>Sandbox</h2>
            <p>A private chain you can build on and break will live here.</p>
          </section>
        )}
      </main>
    </div>
  );
}
