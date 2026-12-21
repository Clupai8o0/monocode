import { useEffect, useState } from "react";
import { copyText } from "../../../platform/tauri/clipboard";
import {
  basename,
  openPathWithDefaultApp,
  revealPath,
} from "../../../platform/tauri/fs";
import { Folder } from "../../../shared/ui/icons";
import {
  defaultAppName,
  isOpenInAppPath,
  openInAppLabel,
  openInAppTextKind,
} from "../model/openInApp";
import { CardButton } from "./BinaryFileView";
import { FileTypeIcon } from "./FileTypeIcon";

type Props = { path: string };

export function OpenInAppCard({ path }: Props) {
  if (!isOpenInAppPath(path)) return null;
  const name = basename(path);
  return (
    <div className="grid h-full place-items-center overflow-auto p-6">
      <div className="min-w-0 max-w-md text-center">
        <div className="mb-3 flex justify-center">
          <FileTypeIcon name={name} isDir={false} size={28} />
        </div>
        <p className="break-all text-[13px] text-content">{name}</p>
        <p className="mt-1 text-[12px] leading-5 text-content/50">
          MonoCode doesn't preview this kind of file.
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <OpenInAppActions key={path} path={path} card />
        </div>
      </div>
    </div>
  );
}

/** Unsaved edits: the other app would open the older saved copy. */
export const SAVE_FIRST = "Save first (⌘S): the app opens the saved copy.";

export function OpenInAppBar({
  path,
  dirty = false,
}: Props & { dirty?: boolean }) {
  const kind = openInAppTextKind(path);
  if (!kind) return null;
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 bg-content/5 px-3 py-1">
      <span className="mr-auto text-[12px] text-content/65">{kind}</span>
      <OpenInAppActions key={path} path={path} dirty={dirty} />
    </div>
  );
}

function OpenInAppActions({
  path,
  card,
  dirty = false,
}: Props & { card?: boolean; dirty?: boolean }) {
  const [name, setName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!dirty) setError((shown) => (shown === SAVE_FIRST ? null : shown));
  }, [dirty]);

  useEffect(() => {
    let active = true;
    void defaultAppName(path).then((name) => {
      if (active) setName(name);
    });
    return () => {
      active = false;
    };
  }, [path]);

  async function run(action: (path: string) => Promise<void>) {
    setError(null);
    try {
      await action(path);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  return (
    <>
      <button
        type="button"
        data-open-in-app=""
        onClick={() =>
          dirty ? setError(SAVE_FIRST) : void run(openPathWithDefaultApp)
        }
        className="flex h-7 items-center rounded-md bg-content/10 px-2.5 text-[12px] text-content hover:bg-content/15"
      >
        {openInAppLabel(name)}
      </button>
      {card && (
        <>
          <CardButton onClick={() => void run(revealPath)}>
            <Folder className="size-3" strokeWidth={1.75} />
            Reveal
          </CardButton>
          <CardButton onClick={() => void run(copyText)}>Copy path</CardButton>
        </>
      )}
      {error && (
        <p
          role="alert"
          className="basis-full break-words text-[11px] text-red-400"
        >
          {error}
        </p>
      )}
    </>
  );
}
