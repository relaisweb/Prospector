import { useInfiniteQuery } from "@tanstack/react-query";
import { get, qs } from "../api";
import { Button } from "./ui";

/** Pagination serveur par curseur (tables paginées côté serveur, §6). */
export function usePaged<T>(key: unknown[], path: string, params: Record<string, string | number | undefined>) {
  const q = useInfiniteQuery({
    queryKey: [...key, params],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => get<T[]>(`${path}${qs({ ...params, cursor: pageParam })}`, signal),
    getNextPageParam: (last) => last.meta?.nextCursor ?? undefined,
  });
  const rows = q.data?.pages.flatMap((p) => p.data) ?? [];
  return { ...q, rows, firstMeta: q.data?.pages[0]?.meta };
}

export function MoreButton({ q }: { q: { hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage: () => unknown } }) {
  if (!q.hasNextPage) return null;
  return (
    <div className="mt-3 text-center">
      <Button onClick={() => q.fetchNextPage()} busy={q.isFetchingNextPage}>
        Charger plus
      </Button>
    </div>
  );
}
