import { useEffect, useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api/client";
import type { Fix, FixComment, FixTalk } from "../../api/types";

/** 챗봇이 다시 쓸 수 있을 때 수정안에 싣는 버튼. 댓글을 골라야 해서 할 일 칸이 아니라 논의 칸에 둔다. */
export const REWRITE_ACTION = "act_fix_revise";
/** 한 번에 넘기는 댓글 수 (서버의 rewritePickMax 와 같다) */
export const PICK_MAX = 20;

const DRAFT_HEAD = /^# (?:.+ )?\d+번째 줄부터$/;

/** 댓글을 달 수 있는 줄인가: 파일 이름이나 줄 번호를 알리는 머리 줄은 아니다 */
export const canCommentLine = (l: string, kind: string): boolean =>
  kind !== "head" && !DRAFT_HEAD.test(l);

export type Thread = { root: FixComment; replies: FixComment[] };

export function threadsOf(talk: FixTalk | undefined): Thread[] {
  const all = talk?.comments ?? [];
  return all
    .filter((c) => !c.parent)
    .map((root) => ({
      root,
      replies: all.filter((c) => c.parent === root.id),
    }));
}

/** 다시 쓰기에 저절로 고르는 것: 풀리지 않았고, 챗봇이 아직 답하지 않았거나 답한 뒤 답글이 더 달린 것 */
export function wantsRewrite({ root, replies }: Thread): boolean {
  if (root.resolved) return false;
  const at = root.reply?.at;
  return !at || replies.some((r) => Date.parse(r.createdAt) > Date.parse(at));
}

/** 논의를 바꾼다. 실패해도 그 사이 바뀐 것이 보이도록 논의와 수정안을 다시 읽는다. */
export function useTalkChange() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (run: () => Promise<void>) => run(),
    onSettled: () => client.invalidateQueries({ queryKey: ["channels"] }),
  });
}

/** 논의가 보이면 마지막 댓글과 챗봇의 답까지 읽은 것으로 적는다. 새 글이 있을 때만, 같은 곳은 한 번만 보낸다. */
export function useSeeTalk(fix: Fix | undefined, talk: FixTalk | undefined, shown: boolean): void {
  const client = useQueryClient();
  const sent = useRef("");
  const id = fix?.id;
  const news = fix?.news ?? 0;
  const comment = Math.max(0, ...(talk?.comments ?? []).map((c) => c.id));
  const round = Math.max(0, ...(talk?.comments ?? []).map((c) => c.reply?.round ?? 0));
  const ready = Boolean(talk) && shown;
  useEffect(() => {
    const key = `${id}/${comment}/${round}`;
    if (!id || !ready || !news || sent.current === key) return;
    sent.current = key;
    api.fixTalk.seen(id, comment, round).then(
      () => client.invalidateQueries({ queryKey: ["channels"] }),
      () => undefined, // 적지 못하면 새 글로 남을 뿐이다
    );
  }, [client, id, ready, news, comment, round]);
}
