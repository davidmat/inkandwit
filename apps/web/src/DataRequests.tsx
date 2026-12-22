/**
 * Asking something about the data kept about you (milestone 20, criterion 7; decision 966), in
 * Membership under Your data: for what the app does not let a member do by themselves. The admin
 * answers within a month, and the answer is read here.
 */
import { DATA_WORDS_MAX, type DataRequest, type DataRequestKind } from "@library/schema";
import { type FormEvent, useEffect, useState } from "react";
import type { Api } from "./api";
import { Time } from "./when";

const ASKS: Record<DataRequestKind, string> = {
  access: "Tell me what is kept about me",
  correction: "Correct something about me",
  erasure: "Delete something about me",
  restriction: "Stop using something about me",
  objection: "I object to a use of my data",
};
const KINDS = Object.keys(ASKS) as DataRequestKind[];

export function DataRequestsSection({ api }: { api: Api }) {
  const [requests, setRequests] = useState<DataRequest[]>([]);
  const [kind, setKind] = useState<DataRequestKind>("access");
  const [words, setWords] = useState("");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.dataRequests().then(
      (list) => setRequests(list.requests),
      (e: Error) => setError(e.message),
    );
  }, [api]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setSaid(false);
    try {
      const asked = await api.askDataRequest({ kind, words });
      setRequests((all) => [asked, ...all]);
      setWords("");
      setSaid(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="ask-data" id="ask-data-section" className="settings-section">
      <h2 id="ask-data">Ask about your data</h2>
      <p>
        You can change and delete what is in your library yourself. For anything else, ask here. The
        person who looks after Ink &amp; Wit answers within a month, and only the two of you can
        read it.
      </p>
      <form className="stack-form" onSubmit={(event) => void submit(event)}>
        <label>
          What you ask
          <select value={kind} onChange={(e) => setKind(e.target.value as DataRequestKind)}>
            {KINDS.map((one) => (
              <option key={one} value={one}>
                {ASKS[one]}
              </option>
            ))}
          </select>
        </label>
        <label>
          {kind === "access" ? "What it is about (optional)" : "What it is about"}
          <textarea
            rows={4}
            value={words}
            maxLength={DATA_WORDS_MAX}
            required={kind !== "access"}
            onChange={(e) => setWords(e.target.value)}
          />
        </label>
        <p>
          <button type="submit" disabled={busy}>
            Send
          </button>{" "}
          <span role="status">{said ? "Sent" : ""}</span>
        </p>
        {error ? <p role="alert">{error}</p> : null}
      </form>
      {requests.length ? (
        <ul className="invitation-rows" aria-label="What you asked">
          {requests.map((request) => (
            <li key={request.id} className="invitation-row">
              <span className="grow">
                {ASKS[request.kind]}
                <br />
                <span className="muted">
                  Asked <Time at={request.createdAt} />,{" "}
                  {request.answeredAt === null ? (
                    <>
                      answered by <Time at={request.dueAt} say="day" /> at the latest
                    </>
                  ) : (
                    <>
                      answered <Time at={request.answeredAt} />
                    </>
                  )}
                </span>
                {request.words ? <span className="data-words">{request.words}</span> : null}
                {request.answer ? (
                  <span className="data-words">
                    <strong>Answer:</strong> {request.answer}
                  </span>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
