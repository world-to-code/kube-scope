import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext } from "react";
import { api } from "../../api/client";
import { githubMeQuery } from "../../api/queries";
import type {
  FixReviewAction,
  FixReviewWrite,
  NewLineComment,
} from "../../api/types";
import { useStoredText } from "../../lib/storage";
import { appForRepo } from "./fixFlow";

/** 이 저장소의 PR 에 내 이름으로 쓸 수 있나 (저장소 주인의 앱으로 GitHub 계정을 이었나). */
export function useCanWrite(repo: string | undefined): boolean {
  const me = useQuery({ ...githubMeQuery(), enabled: Boolean(repo) });
  return Boolean(
    repo && me.data?.available && appForRepo(me.data.apps, repo)?.login,
  );
}

/** 수정안 PR 에 쓴다. 끝나면 파일·스레드·차례와 PR 상태를 다시 읽는다. */
export function useReviewSend(fix: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      action,
      body,
    }: {
      action: FixReviewAction;
      body: FixReviewWrite;
    }) => api.fixReviewWrite(fix, action, body),
    onSuccess: () => {
      void client.invalidateQueries({
        queryKey: ["channels", "fix-review", fix],
      });
      void client.invalidateQueries({
        queryKey: ["channels", "fix-pull", fix],
      });
    },
  });
}

/** 리뷰에 넣어 둔 줄 댓글. 리뷰를 마칠 때 한 번에 보낸다. 브라우저에 남아 새로 고쳐도 사라지지 않는다 (head 커밋마다). */
export function usePending(fix: string, head: string) {
  const [raw, setRaw] = useStoredText(`kubescope.fix.pending.${fix}`);
  let saved: { head: string; items: NewLineComment[] } = { head, items: [] };
  try {
    if (raw) saved = JSON.parse(raw) as typeof saved;
  } catch {
    // 깨진 값은 버린다
  }
  const items = saved.head === head ? saved.items : [];
  const save = (next: NewLineComment[]) =>
    setRaw(next.length ? JSON.stringify({ head, items: next }) : null);
  return {
    items,
    add: (c: NewLineComment) => save([...items, c]),
    remove: (i: number) => save(items.filter((_, j) => j !== i)),
    clear: () => save([]),
    /** 다른 head 에서 넣어 둔 것이 있었나 (커밋이 더해지면 줄이 어긋나 버린다) */
    stale: Boolean(raw) && saved.head !== head && saved.items.length > 0,
  };
}

/** 바뀐 파일 화면에서 쓰기에 필요한 것. 쓸 수 없으면(계정을 잇지 않음) null. */
export interface ReviewWriter {
  send: (action: FixReviewAction, body: FixReviewWrite) => Promise<void>;
  busy: boolean;
  error: unknown;
  head: string;
  pending: ReturnType<typeof usePending>;
}

export const ReviewWriteContext = createContext<ReviewWriter | null>(null);

export function useReviewWriter(): ReviewWriter | null {
  return useContext(ReviewWriteContext);
}
