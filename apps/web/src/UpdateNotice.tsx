/**
 * "A new version is ready" with Reload (epic #131, part 2; decision 524). The notice floats at
 * the foot of the screen until the owner reloads or closes it; the new version also takes over
 * by itself the next time the app is opened.
 */
import { useState } from "react";
import { Icon } from "./Icon";
import { useUpdate } from "./service-worker";

export function UpdateNotice() {
  const update = useUpdate();
  const [closed, setClosed] = useState(false);
  if (!update || closed) return null;
  return (
    <div className="update-notice" role="status">
      <span>A new version is ready.</span>
      <button type="button" className="primary" onClick={update.reload}>
        Reload
      </button>
      <button
        type="button"
        className="icon-button"
        aria-label="Close the notice"
        onClick={() => setClosed(true)}
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}

/** The same, as a line of the build information. */
export function UpdateLine() {
  const update = useUpdate();
  if (!update) return null;
  return (
    <>
      <dt>Update</dt>
      <dd>
        A new version is ready.{" "}
        <button type="button" onClick={update.reload}>
          Reload
        </button>
      </dd>
    </>
  );
}
