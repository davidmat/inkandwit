/** A session that ends while the app is open (#853, decision 1640), from the API to the page. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApi } from "./api";
import { SIGNED_OUT } from "./failures";
import { Failure } from "./Layout";
import { Shell } from "./Shell";

afterEach(cleanup);

const DANA = { id: "u1", name: "Dana", admin: false };
const ROBIN = { id: "u2", name: "Robin", admin: false };

/** An API whose session a test ends, and which a passkey opens again for `next`. */
function server() {
  const on = { user: DANA as typeof DANA | null, next: DANA };
  const calls: string[] = [];
  const api = createApi(
    "https://api.test",
    {
      startRegistration: vi.fn(),
      startAuthentication: vi.fn(async () => ({ id: "cred" }) as never),
    },
    async (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/auth/sign-in/options") return Response.json({ challengeId: "c", options: {} });
      if (path === "/auth/sign-in/verify") {
        on.user = on.next;
        return Response.json(on.user);
      }
      if (path === "/auth/ways")
        return Response.json({ google: false, password: false, signUp: true });
      if (request.method !== "GET")
        calls.push(`${request.method} ${path} ${await request.clone().text()} ${!!on.user}`);
      if (!on.user) return Response.json({ error: "sign in first" }, { status: 401 });
      if (path === "/me") return Response.json(on.user);
      if (path === "/collections") return Response.json({ collections: [] });
      if (path === "/shelves")
        return Response.json({
          reading: 0,
          reference: 0,
          stacks: 0,
          done: 0,
          all: 0,
          deleted: 0,
        });
      return new Response(null, { status: 204 });
    },
  );
  return { on, api, calls };
}

/** A page with a field, whose words go out as a note's would. */
function Page({ api }: { api: ReturnType<typeof createApi> }) {
  const [said, setSaid] = useState("");
  const [read, setRead] = useState(0);
  const save = () =>
    api.addToCollection("c1", "i1").then(
      () => setSaid("Saved"),
      (e: Error) => setSaid(e.message),
    );
  return (
    <div>
      <input aria-label="Words" />
      <button type="button" onClick={() => void save()}>
        Save
      </button>
      <p>Read {read}</p>
      {said === SIGNED_OUT ? (
        <Failure message={said} onRetry={() => setRead((n) => n + 1)} />
      ) : (
        <p>{said}</p>
      )}
    </div>
  );
}

async function open() {
  const { on, api, calls } = server();
  const reload = vi.fn();
  await act(async () => {
    render(
      <Shell api={api} path="/chat" reload={reload}>
        <Page api={api} />
      </Shell>,
    );
  });
  fireEvent.change(await screen.findByLabelText("Words"), { target: { value: "half a thought" } });
  on.user = null;
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  const dialog = await screen.findByRole("dialog", { name: "Sign in again" });
  return { on, calls, reload, dialog };
}

const signIn = async (within_: HTMLElement) =>
  act(async () => {
    fireEvent.click(within(within_).getByRole("button", { name: "Sign in with a passkey" }));
  });

describe("a session that ends while the app is open", () => {
  it("asks to sign in again over the page, and sends the change once more", async () => {
    const { calls, dialog, reload } = await open();
    // Said once, in the app's words, and no account is offered to a member who has one.
    expect(screen.queryByText(/sign in first/i)).toBeNull();
    expect(within(dialog).queryByText("Create an account")).toBeNull();
    await signIn(dialog);
    await screen.findByText("Saved");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((screen.getByLabelText("Words") as HTMLInputElement).value).toBe("half a thought");
    // The change went out again with its words, and was made once.
    expect(calls).toEqual([
      'POST /collections/c1/items {"itemId":"i1"} false',
      'POST /collections/c1/items {"itemId":"i1"} true',
    ]);
    expect(reload).not.toHaveBeenCalled();
  });

  it("loads the page again when somebody else signs in", async () => {
    const { on, calls, dialog, reload } = await open();
    on.next = ROBIN;
    await signIn(dialog);
    await waitFor(() => expect(reload).toHaveBeenCalled());
    // The first member's change is not made in the second one's library.
    expect(calls).toHaveLength(1);
  });

  it("says it on the page once the dialog is closed, with the way back in", async () => {
    const { dialog } = await open();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    });
    await screen.findByText(SIGNED_OUT);
    // What the app reads by itself does not open it again.
    await act(async () => {
      window.dispatchEvent(new Event("library:changed"));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    });
    await signIn(await screen.findByRole("dialog", { name: "Sign in again" }));
    // The page reads again by itself.
    await screen.findByText("Read 1");
  });

  it("goes on when the member signed in again in another tab", async () => {
    const { on, dialog } = await open();
    expect(dialog).toBeTruthy();
    // The dialog is drawn a moment before the shell listens for the way back.
    await act(async () => {});
    on.user = DANA;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await screen.findByText("Saved");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
