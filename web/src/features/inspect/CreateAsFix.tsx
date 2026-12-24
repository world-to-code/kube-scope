import type { CreateResult, FixRequestBody } from "../../api/types";
import { RequestFix } from "../fixes/RequestFix";
import { createFixBlock } from "../../lib/createFix";

/** 확인을 지난 YAML 을 바로 만들지 않고, 그 네임스페이스를 맡는 Argo CD 앱 저장소에 새 파일로 넣는 PR 로 보낸다. */
export function CreateAsFix({ result, text }: { result: CreateResult; text: string }) {
  const block = createFixBlock(result.kind, text);
  const body: FixRequestBody | null = block
    ? null
    : { kind: "create", target: { kind: result.kind, namespace: result.namespace, name: result.name }, manifest: text };
  return (
    <section aria-label="수정안으로 만들기" className="flex flex-col gap-2 rounded-lg border border-line p-3">
      <h3 className="text-sm font-bold text-ink">수정안으로 만들기</h3>
      <p className="text-ink-3">
        Git 에 남길 리소스는 바로 만들지 않고 PR 로 넣습니다. 챗봇이 이 네임스페이스를 맡는 Argo CD 앱의 저장소에 새 파일을 더하고, 병합하면 Argo CD 가 만듭니다.
      </p>
      {block ? (
        <p className="font-semibold text-ink-2">{block}</p>
      ) : (
        <div className="flex justify-start">
          <RequestFix body={body} label="수정안으로 만들기" secondary why="저장소에 새 파일을 넣는 PR 을 챗봇이 만듭니다. 병합 전에는 아무것도 만들어지지 않습니다." />
        </div>
      )}
    </section>
  );
}
