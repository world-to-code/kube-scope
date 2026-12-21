import { splitName } from "../lib/names";

/**
 * 긴 이름을 가운데에서 줄인다. Pod·ReplicaSet 은 끝의 번호로만 구별되므로 끝은 늘 보인다.
 * 짧은 이름은 그대로 한 덩어리다.
 */
export function MidName({ name, className = "" }: { name: string; className?: string }) {
  const [head, tail] = splitName(name);
  if (!tail) return <span className={`truncate ${className}`}>{name}</span>;
  return (
    <span className={`flex min-w-0 ${className}`}>
      <span className="truncate">{head}</span>
      <span className="shrink-0">{tail}</span>
    </span>
  );
}
