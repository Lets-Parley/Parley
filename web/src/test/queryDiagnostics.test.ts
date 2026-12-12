import { QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { captureUndefinedQueries } from "./queryDiagnostics";

it("fails the diagnostic guard when a query has no response", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const expectedLog = vi.fn();
  const finish = captureUndefinedQueries(expectedLog);
  try {
    await expect(client.fetchQuery({
      queryKey: ["guard-fixture"],
      queryFn: async () => undefined,
    })).rejects.toThrow('["guard-fixture"] data is undefined');
  } finally {
    try {
      expect(finish).toThrow('Affected query key: ["guard-fixture"]');
      expect(expectedLog).toHaveBeenCalledWith(expect.stringContaining('Affected query key: ["guard-fixture"]'));
    } finally {
      client.clear();
    }
  }
});
