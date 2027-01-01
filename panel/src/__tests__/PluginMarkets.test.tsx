import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp, ConfigProvider } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { AddedMarket, MarketPlugin, Plugin, PluginsResponse } from "../api";
import { PluginsView } from "../components/PluginsView";
import { useServerEvent } from "../events";
import { lightAntdTheme, ThemeProvider } from "../theme";

vi.mock("../events", () => ({
  useServerEvent: vi.fn(),
  useServerConnection: () => ({ connected: true, failed: false }),
}));

const ADDRESS = "https://raw.githubusercontent.com/you/plugins/HEAD/market.json";

const makePlugin = (fields: Partial<MarketPlugin> = {}): MarketPlugin => ({
  id: "clock",
  name: "Clock",
  version: "1.0.0",
  summary: "Shows the time.",
  author: "You",
  license: "MIT",
  homepage: null,
  reads: ["tasks", "titles"],
  accent: null,
  art: null,
  bytes: 2048,
  sha256: "abc",
  installedVersion: null,
  updateAvailable: false,
  ...fields,
});

const makeMarket = (fields: Partial<AddedMarket> = {}): AddedMarket => ({
  url: ADDRESS,
  label: "you/plugins",
  state: "ok",
  error: null,
  fetchedAt: null,
  skipped: [],
  plugins: [makePlugin()],
  ...fields,
});

const answer = (markets?: AddedMarket[], installed: Plugin[] = [], offered: MarketPlugin[] = []): PluginsResponse => ({
  installed,
  market: { url: "https://example.com/market.json", state: "ok", error: null, fetchedAt: null, plugins: offered },
  markets,
});

function show() {
  const user = userEvent.setup();
  render(
    <ThemeProvider>
      <ConfigProvider theme={lightAntdTheme}>
        <AntApp>
          <PluginsView isMobile={false} onOpenPlugin={vi.fn()} />
        </AntApp>
      </ConfigProvider>
    </ThemeProvider>,
  );
  return user;
}

const section = () => screen.findByRole("region", { name: "you/plugins" });
const popup = (title: string) => screen.findByText(title).then((text) => within(text.closest<HTMLElement>(".ant-popover")!));

describe("Plugin markets of other developers", () => {
  beforeEach(() => {
    vi.spyOn(api, "installedPlugins").mockImplementation(() => new Promise(() => {}));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("names the market, says that nobody checked it, and asks before it installs", async () => {
    vi.spyOn(api, "plugins").mockResolvedValue(answer([makeMarket({ skipped: ["agent-office"] })]));
    const install = vi.spyOn(api, "installPlugin").mockResolvedValue({ ...makePlugin(), source: "market", market: ADDRESS, marketLabel: "you/plugins" });
    const user = show();
    const market = within(await section());
    expect(market.getByText("You added this market. a2a-panel does not check its plugins.")).toBeInTheDocument();
    expect(market.getByText("Left out, because another market has the same id: agent-office")).toBeInTheDocument();

    await user.click(market.getByRole("button", { name: /Install/ }));
    let question = await popup("Install Clock from you/plugins?");
    expect(question.getByText(/did not check this plugin. It can see: your tasks, their titles. It has no network and gets no token/)).toBeInTheDocument();
    await user.click(question.getByRole("button", { name: "Cancel" }));
    expect(install).not.toHaveBeenCalled();

    await user.click(market.getByRole("button", { name: /Install/ }));
    question = await popup("Install Clock from you/plugins?");
    await user.click(question.getByRole("button", { name: "Install" }));
    expect(install).toHaveBeenCalledExactlyOnceWith("clock", ADDRESS);
    expect(await screen.findByRole("button", { name: /Open/ })).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Installed" })).getByTitle(ADDRESS)).toHaveTextContent("you/plugins");
    expect(market.getByText("You have all plugins of this market")).toBeInTheDocument();
  });

  it("keeps the offer when an install fails, and installs from the main market without a question", async () => {
    vi.spyOn(api, "plugins").mockResolvedValue(answer([makeMarket()], [], [makePlugin({ id: "office", name: "Office" })]));
    const install = vi.spyOn(api, "installPlugin").mockRejectedValueOnce(new Error("Market answered 500")).mockResolvedValue(makePlugin({ id: "office", name: "Office" }));
    const user = show();
    const market = within(await section());
    await user.click(market.getByRole("button", { name: /Install/ }));
    await user.click((await popup("Install Clock from you/plugins?")).getByRole("button", { name: "Install" }));
    expect(await screen.findByText("Market answered 500")).toBeInTheDocument();
    expect(market.getByRole("button", { name: /Install/ })).toBeEnabled();

    await user.click(within(screen.getByRole("region", { name: "Market" })).getByRole("button", { name: /Install/ }));
    expect(install).toHaveBeenLastCalledWith("office");
  });

  it("offers an update only from the market the plugin came from", async () => {
    const installed = { ...makePlugin(), source: "market" as const, market: ADDRESS, marketLabel: "you/plugins" };
    const wrong = makePlugin({ version: "9.0.0", installedVersion: "1.0.0", updateAvailable: false });
    const right = makePlugin({ version: "1.2.0", installedVersion: "1.0.0", updateAvailable: true });
    vi.spyOn(api, "plugins").mockResolvedValue(answer([makeMarket({ plugins: [right] })], [installed], [wrong]));
    const install = vi.spyOn(api, "installPlugin").mockResolvedValue({ ...installed, version: "1.2.0" });
    const user = show();
    await user.click(await screen.findByRole("button", { name: /Update to 1.2.0/ }));
    expect(install).toHaveBeenCalledExactlyOnceWith("clock");
    await waitFor(() => expect(screen.queryByRole("button", { name: /Update to/ })).not.toBeInTheDocument());
  });

  it("keeps a plugin whose market was removed, and shows where it came from", async () => {
    const installed = { ...makePlugin(), source: "market" as const, market: ADDRESS, marketLabel: "you/plugins" };
    vi.spyOn(api, "plugins").mockResolvedValue(answer([], [installed, { ...installed, id: "old", name: "Old", marketLabel: undefined }]));
    show();
    expect(await screen.findByText("you/plugins")).toBeInTheDocument();
    expect(screen.getByText(ADDRESS)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /Open/ })).toHaveLength(2);
  });

  it("removes a market after a question, and says why when that fails", async () => {
    vi.spyOn(api, "plugins").mockResolvedValue(answer([makeMarket(), makeMarket({ url: "https://b.example/market.json", label: "b.example", plugins: [] })]));
    const remove = vi.spyOn(api, "removePluginMarket").mockRejectedValueOnce(new Error("More plugin markets is set by the environment variable")).mockResolvedValue({ url: ADDRESS, label: "you/plugins", kept: [] });
    const user = show();
    const market = within(await section());
    const press = async (name: string) => {
      await user.click(market.getByRole("button", { name: /Remove market/ }));
      await user.click((await popup("Remove you/plugins?")).getByRole("button", { name }));
    };
    await press("Cancel");
    expect(remove).not.toHaveBeenCalled();
    await press("Remove");
    expect(await screen.findByText("More plugin markets is set by the environment variable")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "you/plugins" })).toBeInTheDocument();
    await press("Remove");
    await waitFor(() => expect(screen.queryByRole("region", { name: "you/plugins" })).not.toBeInTheDocument());
    expect(remove).toHaveBeenLastCalledWith(ADDRESS);
    expect(screen.getByRole("region", { name: "b.example" })).toBeInTheDocument();
  });

  it("shows a market that is loading, broken or empty without hiding the others", async () => {
    const list = vi.spyOn(api, "plugins").mockResolvedValue(
      answer([
        makeMarket({ url: "https://a.example/market.json", label: "a.example", state: "loading", plugins: [] }),
        makeMarket({ url: "https://b.example/market.json", label: "b.example", state: "error", error: null, plugins: [] }),
        makeMarket({ url: "https://c.example/market.json", label: "c.example", plugins: [] }),
        makeMarket({ state: "error", error: "Request timed out" }),
      ]),
    );
    const user = show();
    expect(await screen.findByLabelText("Loading a.example")).toBeInTheDocument();
    expect(screen.getByText("The market list could not be reached.")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "c.example" })).getByText("No plugins in this market yet")).toBeInTheDocument();
    const market = within(await section());
    expect(market.getByText("Request timed out")).toBeInTheDocument();
    expect(market.getByText("Clock")).toBeInTheDocument();
    await user.click(market.getByRole("button", { name: "Try again" }));
    expect(list).toHaveBeenLastCalledWith(true);

    list.mockResolvedValue(answer([makeMarket()]));
    act(() => vi.mocked(useServerEvent).mock.calls.at(-1)![1]({} as never));
    await waitFor(() => expect(screen.queryByText("Request timed out")).not.toBeInTheDocument());
  });

  it("finds plugins of all markets with the search", async () => {
    const many = Array.from({ length: 6 }, (_, n) => makePlugin({ id: `tool-${n}`, name: `Tool ${n}` }));
    vi.spyOn(api, "plugins").mockResolvedValue(answer([makeMarket()], [], many));
    const user = show();
    const market = within(await section());
    await user.type(screen.getByLabelText("Search plugins"), "tool 3");
    expect(market.getByText("No matching plugins in this market")).toBeInTheDocument();
    await user.clear(screen.getByLabelText("Search plugins"));
    await user.type(screen.getByLabelText("Search plugins"), "clock");
    expect(market.getByText("Clock")).toBeInTheDocument();
    expect(screen.queryByText("Tool 3")).not.toBeInTheDocument();
  });

  describe("Add a market", () => {
    const openForm = async () => {
      const user = show();
      await user.click(await screen.findByRole("button", { name: /Add a market/ }));
      const dialog = within(await screen.findByRole("dialog"));
      return { user, dialog, field: dialog.getByLabelText("Market address") };
    };

    it("adds it with Enter and asks the panel for the new list", async () => {
      const list = vi.spyOn(api, "plugins").mockResolvedValue(answer());
      const add = vi.spyOn(api, "addPluginMarket").mockResolvedValue({ url: ADDRESS, label: "you/plugins", offered: 1, ignored: 0 });
      const { user, dialog, field } = await openForm();
      expect(dialog.getByRole("button", { name: /Add$/ })).toBeDisabled();
      await user.type(field, "   {Enter}");
      expect(add).not.toHaveBeenCalled();
      list.mockResolvedValue(answer([makeMarket()]));
      await user.type(field, "you/plugins{Enter}");
      expect(add).toHaveBeenCalledExactlyOnceWith("you/plugins", expect.any(AbortSignal));
      expect(await screen.findByText("Added you/plugins")).toBeInTheDocument();
      expect(await section()).toBeInTheDocument();
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    });

    it("says why it was refused, keeps the text, and lets the user correct it", async () => {
      vi.spyOn(api, "plugins").mockResolvedValue(answer());
      const add = vi.spyOn(api, "addPluginMarket").mockRejectedValueOnce(new Error("you/plugin could not be added: Market answered 404")).mockRejectedValueOnce("odd");
      const { user, dialog, field } = await openForm();
      await user.type(field, "you/plugin");
      await user.click(dialog.getByRole("button", { name: /Add$/ }));
      expect(await dialog.findByText("you/plugin could not be added: Market answered 404")).toBeInTheDocument();
      expect(field).toHaveValue("you/plugin");
      await user.type(field, "s");
      expect(dialog.queryByText(/could not be added/)).not.toBeInTheDocument();
      await user.click(dialog.getByRole("button", { name: /Add$/ }));
      expect(await dialog.findByText("Could not add this market")).toBeInTheDocument();
      expect(add).toHaveBeenCalledTimes(2);
    });

    it("stops the request when the user cancels, and ignores a late answer", async () => {
      const list = vi.spyOn(api, "plugins").mockResolvedValue(answer());
      const finish: Array<(value: { url: string; label: string; offered: number; ignored: number }) => void> = [];
      const fail: Array<(reason: Error) => void> = [];
      const add = vi.spyOn(api, "addPluginMarket").mockImplementation(() => new Promise((resolve, reject) => {
        finish.push(resolve);
        fail.push(reject);
      }));
      const { user, dialog, field } = await openForm();
      await user.type(field, "you/plugins{Enter}{Enter}");
      expect(add).toHaveBeenCalledTimes(1);
      await user.click(dialog.getByRole("button", { name: "Cancel" }));
      expect(add.mock.calls[0][1]?.aborted).toBe(true);
      await act(async () => finish[0]({ url: ADDRESS, label: "you/plugins", offered: 1, ignored: 0 }));
      expect(screen.queryByText("Added you/plugins")).not.toBeInTheDocument();
      expect(list).toHaveBeenCalledTimes(1);

      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      await user.click(screen.getByRole("button", { name: /Add a market/ }));
      const again = within(await screen.findByRole("dialog"));
      expect(again.getByLabelText("Market address")).toHaveValue("");
      await user.type(again.getByLabelText("Market address"), "a/b{Enter}");
      await user.keyboard("{Escape}");
      await act(async () => fail[1](new Error("late")));
      expect(screen.queryByText("late")).not.toBeInTheDocument();
    });
  });

  it("sends the address of the market, and nothing for the main one", async () => {
    vi.restoreAllMocks();
    const calls: Array<[string, RequestInit | undefined]> = [];
    vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
      calls.push([path, init]);
      return new Response(JSON.stringify({ plugin: makePlugin(), url: ADDRESS, label: "you/plugins", offered: 0, ignored: 0, kept: [] }));
    }));
    try {
      await api.installPlugin("clock", ADDRESS);
      await api.installPlugin("clock", null);
      await api.addPluginMarket("you/plugins");
      await api.removePluginMarket(ADDRESS);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(calls.map(([path, init]) => [init?.method, path, init?.body])).toEqual([
      ["POST", `/api/plugins/clock/install?market=${encodeURIComponent(ADDRESS)}`, undefined],
      ["POST", "/api/plugins/clock/install", undefined],
      ["POST", "/api/plugins/markets", JSON.stringify({ address: "you/plugins" })],
      ["DELETE", "/api/plugins/markets", JSON.stringify({ address: ADDRESS })],
    ]);
  });
});
