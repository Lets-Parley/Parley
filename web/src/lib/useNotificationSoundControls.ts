import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { Me } from "./api";
import { errorText } from "./api";
import { notificationAudio } from "./notificationAudio";
import { saveNotificationSounds } from "./notificationSettings";
import { useToast } from "./ui";

export function useNotificationSoundControls(
  me: Me | null,
  onBlockedChange: (blocked: boolean) => void,
) {
  const qc = useQueryClient();
  const say = useToast();
  const [saving, setSaving] = useState(false);
  const audioRequest = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  const enabled = me?.notificationSounds ?? false;

  async function toggle() {
    if (saving) return;
    const request = ++audioRequest.current;
    const next = !enabled;
    const activation = next ? notificationAudio.activate() : undefined;
    if (!next) {
      notificationAudio.stop();
      onBlockedChange(false);
    }
    setSaving(true);
    try {
      const saved = await saveNotificationSounds(qc, next, me?.id);
      if (next && saved.notificationSounds) {
        void activation?.then(async (ready) => {
          if (request !== audioRequest.current || !mounted.current) return;
          // Another tab or control may have turned sounds Off while audio was starting.
          if (!qc.getQueryData<Me | null>(["me"])?.notificationSounds) return;
          onBlockedChange(!ready);
          if (ready) await notificationAudio.play("poker-start");
        });
      }
    } catch (error) {
      // The save already showed what the server holds; the pre-click value is a guess.
      say(errorText(error));
    } finally {
      if (mounted.current) setSaving(false);
    }
  }

  async function recover() {
    const clicked = me?.id;
    const ready = await notificationAudio.activate();
    if (!mounted.current) return;
    const now = qc.getQueryData<Me | null>(["me"]);
    if (!now?.notificationSounds || now.id !== clicked) return;
    onBlockedChange(!ready);
    if (ready) await notificationAudio.play("poker-start");
  }

  return { enabled, saving, toggle, recover };
}
