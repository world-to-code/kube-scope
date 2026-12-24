import { useMutation } from "@tanstack/react-query";
import { Link } from "react-router";
import { api } from "../../api/client";
import type { FixRequestBody } from "../../api/types";
import { Failure } from "../access/parts";

/**
 * 화면에서 수정안(PR)을 요청하는 버튼. 챗봇이 저장소에서 그 리소스의 파일을 찾아 고치고, 검사를 거쳐 수정안 화면에 올린다.
 * 그 리소스를 고칠 권한이 있어야 한다 (서버가 확인한다). 같은 사람이 1분 안에 다시 누르면 거절된다.
 */
export function RequestFix({ body, label = "수정안 만들기", secondary = false, why }: { body: FixRequestBody | null; label?: string; secondary?: boolean; why?: string }) {
  const ask = useMutation({ mutationFn: (b: FixRequestBody) => api.requestFix(b) });
  if (ask.isSuccess)
    return (
      <p role="status" className="text-sm text-ink-2">
        요청했습니다. 챗봇이 저장소의 파일을 고쳐 검사하면{" "}
        <Link to="/fixes" className="font-semibold text-accent hover:underline">
          수정안
        </Link>
        에 나타납니다.
      </p>
    );
  return (
    <span className="flex flex-wrap items-center justify-end gap-2">
      <Failure error={ask.error} />
      <button
        type="button"
        disabled={!body || ask.isPending}
        onClick={() => body && ask.mutate(body)}
        title={why ?? "저장소의 파일을 고친 PR 을 챗봇이 만듭니다. 병합 전에는 아무것도 바뀌지 않습니다."}
        className={
          secondary
            ? "inline-flex h-9 items-center rounded-md border border-line-strong bg-surface px-3 text-sm font-bold text-ink hover:bg-raised disabled:opacity-50"
            : "inline-flex h-9 items-center rounded-md bg-ink px-4 text-sm font-bold text-surface hover:opacity-90 disabled:opacity-50"
        }
      >
        {ask.isPending ? "요청 중…" : label}
      </button>
    </span>
  );
}
