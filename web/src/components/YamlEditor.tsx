import { lazy, Suspense } from "react";

import type { CompleteResult } from "../lib/policyComplete";
import type { LintIssue } from "../lib/manifestLint";

export interface EditorProps {
  label: string;
  value: string;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  /** 글의 형식. 기본은 yaml */
  format?: "yaml" | "json";
  /** 커서 자리의 추천. 있으면 목록과 흐린 글씨로 보여 주고 Tab 이나 Enter 로 넣는다 */
  complete?: (text: string, pos: number) => CompleteResult | Promise<CompleteResult | null> | null;
  /** 글 검사. 있으면 문제 자리에 밑줄을 긋고 줄 옆에 표시한다 (쓰는 동안 잠깐 멈추면) */
  lint?: (text: string) => LintIssue[] | Promise<LintIssue[]>;
  /** 이 자리로 커서를 옮기고 보이게 한다. n 이 바뀔 때마다 (같은 자리로 다시 가기) */
  jump?: { pos: number; n: number };
  /** 처음 열 때 접어 둘 맨 위 키 (예: status). 읽는 사람이 바꾸는 칸을 먼저 보게 한다 */
  fold?: readonly string[];
}

function PlainEditor({ label, value, onChange, readOnly = false }: Pick<EditorProps, "label" | "value" | "onChange" | "readOnly">) {
  return (
    <textarea
      aria-label={label}
      value={value}
      readOnly={readOnly}
      spellCheck={false}
      autoComplete="off"
      wrap="off"
      onChange={(e) => onChange?.(e.target.value)}
      className="h-full w-full resize-none bg-surface p-3 font-mono text-xs leading-relaxed text-ink"
    />
  );
}

// 편집기를 받지 못해도 글을 보고 고칠 수 있게 한다.
const CodeEditor = lazy(() => import("./CodeEditor").catch(() => ({ default: PlainEditor })));

/** YAML 을 보거나 고친다. 편집기 코드는 쓸 때만 받는다. 높이는 className 으로 정한다. */
export function YamlEditor({ className = "", ...props }: EditorProps & { className?: string }) {
  return (
    <div className={`overflow-hidden rounded-md border border-line-strong ${className}`}>
      {/* 받는 동안 쓴 글을 잃거나 커서가 튀지 않게, 편집기가 나올 때까지는 읽기만 한다. */}
      <Suspense fallback={<PlainEditor label={props.label} value={props.value} {...(props.onChange ? { onChange: props.onChange } : {})} readOnly />}>
        <CodeEditor {...props} />
      </Suspense>
    </div>
  );
}
