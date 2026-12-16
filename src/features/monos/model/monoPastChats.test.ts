// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import {
  forgetPastChat,
  isPastMonoChat,
  pastChats,
  pastChatsSnapshot,
  rememberPastChat,
  subscribePastChats,
} from "./monoPastChats";

beforeEach(() => {
  localStorage.clear();
});

it("lists a Mono's past chats newest first, deduped by id and isolated per Mono", () => {
  rememberPastChat("a", { id: "1", title: "First", at: 100 });
  rememberPastChat("a", { id: "2", title: "Second", at: 200 });
  rememberPastChat("b", { id: "3", title: "Other", at: 300 });
  rememberPastChat("a", { id: "1", title: "First again", at: 400 });

  expect(pastChats("a").map((chat) => chat.title)).toEqual([
    "First again",
    "Second",
  ]);
  expect(pastChats("b")).toEqual([{ id: "3", title: "Other", at: 300 }]);
  expect(pastChats("none")).toEqual([]);
});

it("caps each Mono at 50 past chats and survives corrupt storage", () => {
  for (let at = 0; at < 60; at += 1) {
    rememberPastChat("a", { id: `${at}`, title: `Chat ${at}`, at });
  }
  const list = pastChats("a");
  expect(list).toHaveLength(50);
  expect(list[0]?.id).toBe("59");
  expect(list[49]?.id).toBe("10");

  localStorage.setItem("monocode:mono-past-chats", "not json");
  expect(pastChats("a")).toEqual([]);
});

it("forgets a single past chat without affecting others", () => {
  rememberPastChat("a", { id: "1", title: "First", at: 100 });
  rememberPastChat("a", { id: "2", title: "Second", at: 200 });
  forgetPastChat("a", "1");

  expect(pastChats("a")).toEqual([{ id: "2", title: "Second", at: 200 }]);
  forgetPastChat("a", "2");
  expect(pastChats("a")).toEqual([]);
});

it("reads the old fork storage key once when the new key is empty", () => {
  localStorage.setItem(
    "monocode.fork.monoPastConversations",
    JSON.stringify({
      a: [
        { id: "old-1", title: "Old chat", at: 50 },
        { id: "old-2", title: "Newer old chat", at: 150 },
      ],
    }),
  );

  expect(pastChats("a").map((chat) => chat.id)).toEqual(["old-2", "old-1"]);
  // Migrated into the new key so forgetting does not resurrect old entries.
  expect(localStorage.getItem("monocode:mono-past-chats")).not.toBeNull();
  forgetPastChat("a", "old-1");
  forgetPastChat("a", "old-2");
  expect(pastChats("a")).toEqual([]);
});

it("keeps legacy transcript ids even when migration or the next chat evicts them", () => {
  localStorage.setItem("monocode:mono-past-chat-ids", JSON.stringify(["existing"]));
  localStorage.setItem("monocode.fork.monoPastConversations", JSON.stringify({
    a: Array.from({ length: 51 }, (_, at) => ({ id: `old-${at}`, title: "Old", at })),
  }));
  expect(pastChats("a")).toHaveLength(50);
  rememberPastChat("a", { id: "new", title: "New", at: 100 });
  localStorage.removeItem("monocode.fork.monoPastConversations");
  expect(pastChats("a").some((chat) => chat.id === "old-1")).toBe(false);
  for (const id of ["existing", "old-0", "old-1", "new"]) {
    expect(isPastMonoChat(id)).toBe(true);
  }
});

it("repairs an earlier migration without adding old rows back to the visible list", () => {
  const legacy = { id: "evicted", title: "Old", at: 1 };
  const current = { id: "visible", title: "Current", at: 2 };
  localStorage.setItem("monocode.fork.monoPastConversations", JSON.stringify({ a: [legacy] }));
  localStorage.setItem("monocode:mono-past-chats", JSON.stringify({ a: [current] }));
  expect(isPastMonoChat(legacy.id)).toBe(true);
  expect(pastChats("a")).toEqual([current]);
  expect(JSON.parse(localStorage.getItem("monocode:mono-past-chat-ids")!)).toEqual(
    expect.arrayContaining([legacy.id, current.id]),
  );
});

it("notifies subscribers and returns stable snapshots until changed", () => {
  const listener = vi.fn();
  const unsubscribe = subscribePastChats(listener);

  const first = pastChatsSnapshot("a");
  const second = pastChatsSnapshot("a");
  expect(first).toBe(second);

  rememberPastChat("a", { id: "1", title: "Hello", at: 10 });
  expect(listener).toHaveBeenCalledTimes(1);

  const afterAdd = pastChatsSnapshot("a");
  expect(afterAdd).toBe(pastChatsSnapshot("a"));
  expect(afterAdd).not.toBe(first);
  expect(afterAdd).toEqual([{ id: "1", title: "Hello", at: 10 }]);

  forgetPastChat("a", "1");
  expect(listener).toHaveBeenCalledTimes(2);
  expect(pastChatsSnapshot("a")).toEqual([]);

  unsubscribe();
  rememberPastChat("a", { id: "2", title: "After unsubscribe", at: 20 });
  expect(listener).toHaveBeenCalledTimes(2);
});

it("knows a set-aside chat id", async () => {
  const { rememberPastChat, isPastMonoChat } = await import("./monoPastChats");
  rememberPastChat("mono-x", { id: "chat-kept", title: "Old", at: 1 });
  expect(isPastMonoChat("chat-kept")).toBe(true);
  expect(isPastMonoChat("chat-other")).toBe(false);
});

it("still knows a set-aside chat after it falls off the capped list", async () => {
  const { rememberPastChat, isPastMonoChat } = await import("./monoPastChats");
  for (let i = 0; i < 60; i += 1) {
    rememberPastChat("mono-cap", { id: `cap-${i}`, title: "t", at: i });
  }
  expect(isPastMonoChat("cap-0")).toBe(true);
});

it("forgets a deleted chat on every Mono", async () => {
  const { rememberPastChat, forgetPastChatEverywhere, pastChats } =
    await import("./monoPastChats");
  rememberPastChat("mono-a", { id: "gone", title: "x", at: 1 });
  rememberPastChat("mono-b", { id: "stays", title: "y", at: 2 });
  forgetPastChatEverywhere("gone");
  expect(pastChats("mono-a")).toEqual([]);
  expect(pastChats("mono-b").map((chat) => chat.id)).toEqual(["stays"]);
});
