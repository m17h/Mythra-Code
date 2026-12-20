// Images for a message: pasted, dropped or picked, sent to the engine with `blob.put` (protocol.md
// §4.3), and kept in the draft as BlobRefs. Thumbnails come from the file the user gave us; after a
// reload they come back through `blob.read` when the engine still has the blob.
import { type MythraClient, readBlob } from "@mythra/client";
import { type BlobRef, ImageMime } from "@mythra/protocol";
import { useEffect, useRef, useState } from "react";
import { useClient } from "../data/hooks.ts";
import { describe } from "./submit.ts";

export const MAX_IMAGE_BYTES = 6 * 1024 * 1024;

export interface Upload {
  key: string;
  name: string;
  url: string;
  error?: string | undefined;
}

// Object URLs for images uploaded in this session, by digest. Lives as long as the page.
const previews = new Map<string, string>();
const unreadable = new Set<string>();

function base64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error ?? new Error("Couldn't read the file"));
    reader.readAsDataURL(file);
  });
}

/** Why this file can't be attached, or undefined. */
export function refuse(file: File): string | undefined {
  if (!ImageMime.safeParse(file.type).success)
    return `${file.name || "That file"} isn't an image. Attach PNG, JPEG, GIF or WebP.`;
  if (file.size > MAX_IMAGE_BYTES) return `${file.name || "That image"} is over 6 MB.`;
  return;
}

export function filesIn(list: FileList | null | undefined): File[] {
  return list ? [...list] : [];
}

export function useUploads(attach: (blob: BlobRef) => void) {
  const client = useClient();
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [notice, setNotice] = useState<string>();
  const attachRef = useRef(attach);
  attachRef.current = attach;

  function add(files: readonly File[]) {
    setNotice(undefined);
    for (const file of files) {
      const why = refuse(file);
      if (why) {
        setNotice(why);
        continue;
      }
      const key = crypto.randomUUID();
      const url = URL.createObjectURL(file);
      setUploads((list) => [...list, { key, name: file.name || "image", url }]);
      void put(client, file).then(
        (blob) => {
          previews.set(blob.digest, url);
          setUploads((list) => list.filter((u) => u.key !== key));
          attachRef.current(blob);
        },
        (err) =>
          setUploads((list) =>
            list.map((u) => (u.key === key ? { ...u, error: describe(err) } : u)),
          ),
      );
    }
  }

  function dismiss(key: string) {
    setUploads((list) => {
      const gone = list.find((u) => u.key === key);
      if (gone) URL.revokeObjectURL(gone.url);
      return list.filter((u) => u.key !== key);
    });
  }

  return {
    uploads,
    uploading: uploads.some((u) => !u.error),
    notice,
    clearNotice: () => setNotice(undefined),
    /** Paste, drop or pick: uploads what it can, or says why it can't (`refuseAll`). */
    add: (files: readonly File[], refuseAll?: string) =>
      refuseAll ? setNotice(refuseAll) : add(files),
    dismiss,
  };
}

async function put(client: Pick<MythraClient, "call">, file: File): Promise<BlobRef> {
  const { result } = await client.call("blob.put", {
    name: file.name || "image",
    mime: file.type,
    dataBase64: await base64(file),
  });
  return result.blob as BlobRef;
}

/** A thumbnail URL for an attached image, or undefined while (or if) it can't be shown. */
export function usePreview(blob: BlobRef): string | undefined {
  const client = useClient();
  const [url, setUrl] = useState(() => previews.get(blob.digest));
  useEffect(() => {
    if (url || unreadable.has(blob.digest)) return;
    let live = true;
    readBlob(client, blob.digest).then(
      ({ bytes, mime }) => {
        const made = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }));
        previews.set(blob.digest, made);
        if (live) setUrl(made);
      },
      () => unreadable.add(blob.digest),
    );
    return () => {
      live = false;
    };
  }, [client, blob.digest, url]);
  return url;
}
