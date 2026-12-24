import { Fragment } from "react";

/** 긴 이름(system:serviceaccount:ns/name, ns / Pod / name)을 ":" 와 "/" 뒤에서 줄 바꿈할 수 있게. 그래도 안 들어가면 글자 사이에서. */
export function Breakable({ text }: { text: string }) {
  const parts = text.split(/(?<=[:/])/);
  return (
    <span className="break-words">
      {parts.map((p, i) => (
        <Fragment key={i}>
          {p}
          {i < parts.length - 1 ? <wbr /> : null}
        </Fragment>
      ))}
    </span>
  );
}
