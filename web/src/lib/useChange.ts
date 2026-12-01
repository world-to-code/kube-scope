import { useMutation, useQueryClient } from "@tanstack/react-query";

/** 변경 하나를 실행한다. 실패해도 일부가 바뀌었을 수 있으므로 성공과 실패 모두 목록을 다시 받는다. */
export function useChange() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (run: () => Promise<void>) => run(),
    onSettled: () => client.invalidateQueries({ queryKey: ["access"] }),
  });
}
