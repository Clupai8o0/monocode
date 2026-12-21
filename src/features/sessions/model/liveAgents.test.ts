import { expect, it } from "vitest";
import { isLiveAgentSession } from "./liveAgents";

it("leaves inbox discussions and orchestration workers out", () => {
  expect(isLiveAgentSession({})).toBe(true);
  expect(isLiveAgentSession({ orchestrationLeadId: "lead" })).toBe(false);
  expect(
    isLiveAgentSession({
      inboxAsk: {
        key: "github:github.com:/acme/app/pull/42",
        title: "Fix login",
        url: "https://github.com/acme/app/pull/42",
        provider: "github",
      },
    }),
  ).toBe(false);
});
