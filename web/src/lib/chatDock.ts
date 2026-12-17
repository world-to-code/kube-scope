import { useCallback } from "react";
import { useStoredFlag, useStoredText } from "./storage";

const OPEN = "kubescope.dock.open";
const CHANNEL = "kubescope.dock.channel";

/**
 * 오른쪽 대화 창의 상태. 앱 틀에 있어 화면을 옮겨도 닫히지 않고, 열림과 고른 채널은 브라우저에 기억한다.
 * show(id) 는 그 채널로 창을 연다 (챗봇에게 묻기에서 보낸 뒤 그 질문방을 연다).
 */
export function useChatDock() {
  const [open, setOpen] = useStoredFlag(OPEN, false);
  const [channel, setChannel] = useStoredText(CHANNEL);
  const show = useCallback(
    (id?: string) => {
      if (id) setChannel(id);
      setOpen(true);
    },
    [setChannel, setOpen],
  );
  const close = useCallback(() => setOpen(false), [setOpen]);
  return { open, channel, show, close, pick: setChannel };
}

/** 채널 화면에서는 같은 대화가 겹치므로 대화 창을 두지 않는다. */
export const dockHiddenAt = (pathname: string) => pathname === "/channels" || pathname.startsWith("/channels/");
