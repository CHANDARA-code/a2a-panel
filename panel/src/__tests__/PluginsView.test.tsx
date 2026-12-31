import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App as AntApp, ConfigProvider } from "antd";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { MarketPlugin, Plugin, PluginsResponse } from "../api";
import { PluginsView } from "../components/PluginsView";
import { useServerEvent } from "../events";
import { lightAntdTheme, ThemeProvider } from "../theme";

vi.mock("../events", () => ({
  useServerEvent: vi.fn(),
  useServerConnection: () => ({ connected: true, failed: false }),
}));

function makePlugin(overrides: Partial<Plugin> = {}): Plugin {
  return {
    id: "agent-office",
    name: "Agent Office",
    version: "1.0.0",
    summary: "Watch agents move between desks.",
    author: "A2A Team",
    license: "MIT",
    homepage: "https://example.com/agent-office",
    reads: ["tasks", "titles"],
    accent: "#d46f49",
    art: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><script>window.__xss=1</script><rect width="320" height="180" fill="#d46f49"/></svg>',
    bytes: 4096,
    sha256: "abc123",
    source: "market",
    ...overrides,
  };
}

function makeMarketPlugin(overrides: Partial<MarketPlugin> = {}): MarketPlugin {
  return {
    ...makePlugin(overrides),
    installedVersion: null,
    updateAvailable: false,
    ...overrides,
  };
}

function renderPluginsView(onOpenPlugin = vi.fn(), isMobile = false) {
  return {
    onOpenPlugin,
    ...render(
      <ThemeProvider>
        <ConfigProvider theme={lightAntdTheme}>
          <AntApp>
            <PluginsView isMobile={isMobile} onOpenPlugin={onOpenPlugin} />
          </AntApp>
        </ConfigProvider>
      </ThemeProvider>,
    ),
  };
}

describe("PluginsView", () => {
  beforeEach(() => {
    vi.spyOn(api, "installedPlugins").mockImplementation(() => new Promise(() => {}));
  });

  it("shows installed plugins at once while the market is still loading", async () => {
    vi.spyOn(api, "installedPlugins").mockResolvedValue([makePlugin({ id: "agent-office", name: "Agent Office" })]);
    vi.spyOn(api, "plugins").mockImplementation(() => new Promise(() => {}));
    renderPluginsView();
    expect(await screen.findByText("Agent Office")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Open/ })).toBeEnabled();
    expect(screen.getByLabelText("Loading the market")).toBeInTheDocument();
    expect(screen.queryByText("No plugins in the market yet")).not.toBeInTheDocument();
  });

  it("keeps showing the last good market list when the market cannot be reached", async () => {
    vi.spyOn(api, "plugins").mockResolvedValue({
      installed: [],
      market: { url: "https://example.com/market.json", state: "error", error: "Network timeout", fetchedAt: "2026-12-30T10:00:00.000Z", plugins: [{ ...makePlugin({ id: "agent-office", name: "Agent Office" }), installedVersion: null, updateAvailable: false }] },
    });
    renderPluginsView();
    expect(await screen.findByText("Could not load the plugin market")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Install/ })).toBeEnabled();
  });

  it("shows skeletons while loading, renders art only as img data URI, reads in plain words, and security note", async () => {
    let resolveLoad!: (value: PluginsResponse) => void;
    vi.spyOn(api, "plugins").mockImplementation(
      () =>
        new Promise<PluginsResponse>((resolve) => {
          resolveLoad = resolve;
        }),
    );

    const { container } = renderPluginsView();
    expect(screen.getByLabelText("Loading plugins")).toBeInTheDocument();

    const localInstalled = makePlugin({
      id: "local-clock",
      name: "Local Clock",
      reads: [],
      source: "local",
      homepage: null,
      bytes: 512,
    });
    const marketItem = makeMarketPlugin({
      id: "agent-office",
      name: "Agent Office",
      reads: ["tasks", "titles", "sessions", "approvals"],
    });

    act(() => {
      resolveLoad({
        installed: [localInstalled],
        market: {
          url: "https://example.com/market.json",
          state: "ok",
          error: null,
          fetchedAt: "2026-12-30T10:00:00.000Z",
          plugins: [marketItem],
        },
      });
    });

    expect(await screen.findByText("Agent Office")).toBeInTheDocument();
    expect(screen.getByText("Extra pages for your panel. Each one is downloaded only when you install it.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Installed" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Market" })).toBeInTheDocument();
    expect(screen.getByText("Local")).toBeInTheDocument();
    expect(screen.getByText("Can see: nothing")).toBeInTheDocument();
    expect(screen.getByText("Can see: your tasks, their titles, your sessions, waiting approvals")).toBeInTheDocument();
    expect(screen.getByText("0.5 KB")).toBeInTheDocument();
    expect(screen.getByText("4 KB")).toBeInTheDocument();
    expect(screen.getByText("Make your own")).toBeInTheDocument();
    expect(
      screen.getByText("Plugins run in a closed frame. They get no token and no network, and they cannot approve anything."),
    ).toBeInTheDocument();

    const homepageLink = screen.getByRole("link", { name: "Homepage" });
    expect(homepageLink).toHaveAttribute("href", "https://example.com/agent-office");
    expect(homepageLink).toHaveAttribute("rel", "noreferrer noopener");

    const guideLink = screen.getByRole("link", { name: /Read the guide/i });
    expect(guideLink).toHaveAttribute("href", "https://github.com/CHANDARA-code/a2a-panel/blob/main/docs/plugins.md");
    expect(guideLink).toHaveAttribute("rel", "noreferrer noopener");

    const artImgs = container.querySelectorAll("img.plugin-art-img");
    expect(artImgs).toHaveLength(2);
    for (const img of artImgs) {
      expect(img.getAttribute("alt")).toBe("");
      expect(img.getAttribute("src")).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
    }
    expect(container.querySelector("script")).toBeNull();
    expect(screen.queryByLabelText("Search plugins")).not.toBeInTheDocument();
  });

  it("shows search starting at 7 plugins and filters cards", async () => {
    const user = userEvent.setup();
    const plugins = Array.from({ length: 7 }, (_, i) =>
      makeMarketPlugin({ id: `plugin-${i}`, name: `Plugin ${i}`, summary: `Summary ${i}` }),
    );
    vi.spyOn(api, "plugins").mockResolvedValue({
      installed: [],
      market: { url: "https://example.com/market.json", state: "ok", error: null, fetchedAt: null, plugins },
    });

    renderPluginsView();

    const search = await screen.findByLabelText("Search plugins");
    await user.type(search, "Plugin 5");

    expect(screen.getByText("Plugin 5")).toBeInTheDocument();
    expect(screen.queryByText("Plugin 1")).not.toBeInTheDocument();
  });

  it("installs a market plugin and moves it into Installed with Open", async () => {
    const user = userEvent.setup();
    const marketItem = makeMarketPlugin({ id: "agent-office", name: "Agent Office" });
    const installedResult = makePlugin({ id: "agent-office", name: "Agent Office", installedAt: "2026-12-30T10:10:00.000Z" });
    vi.spyOn(api, "plugins").mockResolvedValue({
      installed: [],
      market: { url: "https://example.com/market.json", state: "ok", error: null, fetchedAt: null, plugins: [marketItem] },
    });
    const installSpy = vi.spyOn(api, "installPlugin").mockResolvedValue(installedResult);
    const onOpen = vi.fn();

    renderPluginsView(onOpen);

    expect(await screen.findByText("Agent Office")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Installed" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Install/i }));
    expect(installSpy).toHaveBeenCalledWith("agent-office");

    const installedHeading = await screen.findByRole("heading", { name: "Installed" });
    const installedSection = installedHeading.closest("section") as HTMLElement;
    const openButton = within(installedSection).getByRole("button", { name: /Open/i });
    await user.click(openButton);
    expect(onOpen).toHaveBeenCalledWith(installedResult);
  });

  it("updates an installed plugin when updateAvailable is true", async () => {
    const user = userEvent.setup();
    const oldPlugin = makePlugin({ id: "agent-office", name: "Agent Office", version: "1.0.0" });
    const marketNew = makeMarketPlugin({
      id: "agent-office",
      name: "Agent Office",
      version: "1.2.0",
      installedVersion: "1.0.0",
      updateAvailable: true,
    });
    const updatedPlugin = makePlugin({ id: "agent-office", name: "Agent Office", version: "1.2.0" });

    vi.spyOn(api, "plugins").mockResolvedValue({
      installed: [oldPlugin],
      market: { url: "https://example.com/market.json", state: "ok", error: null, fetchedAt: null, plugins: [marketNew] },
    });
    const installSpy = vi.spyOn(api, "installPlugin").mockResolvedValue(updatedPlugin);

    renderPluginsView();

    const updateBtn = await screen.findByRole("button", { name: /Update to 1\.2\.0/i });
    await user.click(updateBtn);

    expect(installSpy).toHaveBeenCalledWith("agent-office");
    await waitFor(() => {
      expect(screen.getByText("v1.2.0")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Update to 1\.2\.0/i })).not.toBeInTheDocument();
    });
  });

  it("requires confirmation before removing an installed plugin", async () => {
    const user = userEvent.setup();
    const installedItem = makePlugin({ id: "agent-office", name: "Agent Office" });
    vi.spyOn(api, "plugins").mockResolvedValue({
      installed: [installedItem],
      market: { url: "https://example.com/market.json", state: "ok", error: null, fetchedAt: null, plugins: [] },
    });
    const removeSpy = vi.spyOn(api, "removePlugin").mockResolvedValue({ removed: true });

    renderPluginsView();

    const removeBtn = await screen.findByRole("button", { name: /Remove/i });
    await user.click(removeBtn);

    expect(await screen.findByText("Remove Agent Office?")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(removeSpy).not.toHaveBeenCalled();

    await user.click(removeBtn);
    const popover = (await screen.findByText("Remove Agent Office?")).closest(".ant-popover") as HTMLElement;
    await user.click(within(popover).getByRole("button", { name: "Remove" }));

    await waitFor(() => {
      expect(removeSpy).toHaveBeenCalledWith("agent-office");
      expect(screen.queryByRole("heading", { name: "Installed" })).not.toBeInTheDocument();
    });
  });

  it("keeps installed plugins usable when the market fails and supports Try again and SSE reload", async () => {
    const user = userEvent.setup();
    const handlers = new Map<string, (data: unknown) => void>();
    vi.mocked(useServerEvent).mockImplementation((name, handler) => {
      handlers.set(name, handler as (data: unknown) => void);
    });

    const installedItem = makePlugin({ id: "agent-office", name: "Agent Office" });
    const pluginsSpy = vi
      .spyOn(api, "plugins")
      .mockResolvedValueOnce({
        installed: [installedItem],
        market: {
          url: "https://example.com/market.json",
          state: "error",
          error: "Network timeout",
          fetchedAt: null,
          plugins: [],
        },
      })
      .mockResolvedValue({
        installed: [installedItem],
        market: {
          url: "https://example.com/market.json",
          state: "ok",
          error: null,
          fetchedAt: "2026-12-30T10:15:00.000Z",
          plugins: [],
        },
      });
    const onOpen = vi.fn();

    renderPluginsView(onOpen);

    expect(await screen.findByText("Could not load the plugin market")).toBeInTheDocument();
    expect(screen.getByText("Network timeout")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Open/i }));
    expect(onOpen).toHaveBeenCalledWith(installedItem);

    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(pluginsSpy).toHaveBeenCalledWith(true);
      expect(screen.getByText("No plugins in the market yet")).toBeInTheDocument();
    });

    act(() => {
      handlers.get("plugins")?.({});
    });
    await waitFor(() => {
      expect(pluginsSpy).toHaveBeenCalledTimes(3);
    });
  });

  function mockMarket(installed: Plugin[], market: MarketPlugin[]) {
    return vi.spyOn(api, "plugins").mockResolvedValue({
      installed,
      market: { url: "https://example.com/market.json", state: "ok", error: null, fetchedAt: null, plugins: market },
    });
  }

  it("says why an install failed and lets the user try again", async () => {
    const user = userEvent.setup();
    mockMarket([], [makeMarketPlugin()]);
    const install = vi.spyOn(api, "installPlugin").mockRejectedValueOnce(new Error("Downloaded file checksum does not match the market list")).mockResolvedValue(makePlugin());
    renderPluginsView();
    await user.click(await screen.findByRole("button", { name: /Install/ }));
    expect(await screen.findByText("Downloaded file checksum does not match the market list")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Installed" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Install/ }));
    expect(await screen.findByRole("heading", { name: "Installed" })).toBeInTheDocument();
    expect(install).toHaveBeenCalledTimes(2);
  });

  it("keeps the installed version when an update or a removal fails", async () => {
    const user = userEvent.setup();
    mockMarket([makePlugin()], [makeMarketPlugin({ version: "1.2.0", installedVersion: "1.0.0", updateAvailable: true })]);
    vi.spyOn(api, "installPlugin").mockRejectedValue(new Error("Market answered 500"));
    vi.spyOn(api, "removePlugin").mockRejectedValue(new Error("Could not delete the folder"));
    renderPluginsView();
    await user.click(await screen.findByRole("button", { name: /Update to 1\.2\.0/ }));
    expect(await screen.findByText("Market answered 500")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Remove/ }));
    const popover = (await screen.findByText("Remove Agent Office?")).closest(".ant-popover") as HTMLElement;
    await user.click(within(popover).getByRole("button", { name: "Remove" }));
    expect(await screen.findByText("Could not delete the folder")).toBeInTheDocument();
    expect(screen.getByText("v1.0.0")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Update to 1\.2\.0/ })).toBeEnabled();
  });

  it("shows an error with Try again when the panel does not answer, and Refresh asks the market again", async () => {
    const user = userEvent.setup();
    const plugins = vi.spyOn(api, "plugins").mockRejectedValueOnce(new Error("The panel is offline"));
    renderPluginsView();
    expect(await screen.findByText("The panel is offline")).toBeInTheDocument();
    mockMarket([], [makeMarketPlugin()]);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Agent Office")).toBeInTheDocument();
    expect(screen.queryByText("The panel is offline")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Refresh/ }));
    await waitFor(() => expect(plugins).toHaveBeenCalledTimes(3));
    expect(plugins).toHaveBeenLastCalledWith(true);
  });

  it("ignores colours and addresses that are not safe", async () => {
    mockMarket([
      makePlugin({ id: "one-plugin", name: "One", accent: "url(https://example.com/x)", homepage: "javascript:alert(1)" }),
      makePlugin({ id: "two-plugin", name: "Two", accent: null, homepage: "not an address" }),
    ], []);
    const { container } = renderPluginsView();
    expect(await screen.findByText("One")).toBeInTheDocument();
    expect(container.innerHTML).not.toContain("url(https://example.com/x)");
    expect(container.innerHTML).not.toContain("javascript:");
    expect(screen.queryByText("Homepage")).not.toBeInTheDocument();
  });

  function mockMedia(matching: string[]) {
    window.matchMedia = (query) => ({
      matches: matching.includes(query), media: query, onchange: null,
      addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => false,
    });
  }

  const usualMedia = window.matchMedia;
  afterEach(() => {
    window.matchMedia = usualMedia;
    Reflect.deleteProperty(document, "startViewTransition");
  });

  function moveOverArt(container: HTMLElement) {
    const art = container.querySelector(".plugin-art") as HTMLElement;
    vi.spyOn(art, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100, x: 0, y: 0, toJSON: () => ({}) });
    const send = (type: string) => {
      const event = new MouseEvent(type, { bubbles: true, clientX: 200, clientY: 0 });
      Object.defineProperty(event, "pointerType", { value: "mouse" });
      fireEvent(art, event);
    };
    return { art, move: () => send("pointermove"), leave: () => send("pointerout") };
  }

  it("tilts the picture under a mouse and lets it go back", async () => {
    mockMedia(["(pointer: fine)"]);
    mockMarket([makePlugin()], []);
    const { container } = renderPluginsView();
    await screen.findByText("Agent Office");
    const { art, move, leave } = moveOverArt(container);
    move();
    expect(art.style.getPropertyValue("--plugin-rx")).toBe("3.00deg");
    expect(art.style.getPropertyValue("--plugin-ry")).toBe("3.00deg");
    leave();
    expect(art.style.getPropertyValue("--plugin-rx")).toBe("0deg");
  });

  it("moves nothing and installs without waiting when the user prefers less motion", async () => {
    const user = userEvent.setup();
    mockMedia(["(pointer: fine)", "(prefers-reduced-motion: reduce)"]);
    const transition = vi.fn();
    Object.defineProperty(document, "startViewTransition", { configurable: true, value: transition });
    mockMarket([], [makeMarketPlugin()]);
    vi.spyOn(api, "installPlugin").mockResolvedValue(makePlugin());
    const { container } = renderPluginsView();
    await screen.findByText("Agent Office");
    const { art, move } = moveOverArt(container);
    move();
    expect(art.style.getPropertyValue("--plugin-rx")).toBe("");
    await user.click(screen.getByRole("button", { name: /Install/ }));
    expect(await screen.findByRole("heading", { name: "Installed" })).toBeInTheDocument();
    expect(transition).not.toHaveBeenCalled();
  });

  it("moves the card with a view transition where the browser has one", async () => {
    const user = userEvent.setup();
    const transition = vi.fn((run: () => void) => { run(); return { ready: Promise.resolve(), finished: Promise.resolve(), skipTransition: () => {} }; });
    Object.defineProperty(document, "startViewTransition", { configurable: true, value: transition });
    mockMarket([], [makeMarketPlugin()]);
    vi.spyOn(api, "installPlugin").mockResolvedValue(makePlugin());
    renderPluginsView();
    await user.click(await screen.findByRole("button", { name: /Install/ }));
    expect(await screen.findByRole("heading", { name: "Installed" })).toBeInTheDocument();
    expect(transition).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the page", () => document.documentElement],
    ["what is behind the moving card, as in Firefox", () => document.querySelector(".plugin-grid") as HTMLElement],
  ])("gives a click during the page animation to the button below it, once, and only while it runs, when it lands on %s", async (_where, landsOn) => {
    const user = userEvent.setup();
    let end = () => {};
    const finished = new Promise<void>((resolve) => { end = resolve; });
    const skipTransition = vi.fn(() => end());
    Object.defineProperty(document, "startViewTransition", { configurable: true, value: (run: () => void) => { run(); return { ready: Promise.reject(new Error("skipped")), finished, skipTransition }; } });
    mockMarket([], [makeMarketPlugin()]);
    vi.spyOn(api, "installPlugin").mockResolvedValue(makePlugin());
    const { onOpenPlugin } = renderPluginsView();
    await user.click(await screen.findByRole("button", { name: /Install/ }));
    await screen.findByRole("heading", { name: "Installed" });
    const open = screen.getByRole("button", { name: /Open/ });
    const below = vi.fn(() => open);
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: below });
    const pressPage = () => { for (const kind of ["pointerdown", "pointerup", "click"]) fireEvent(landsOn(), new MouseEvent(kind, { bubbles: true, button: 0, clientX: 5, clientY: 6 })); };
    pressPage();
    await waitFor(() => expect(onOpenPlugin).toHaveBeenCalledTimes(1));
    expect(skipTransition).toHaveBeenCalledTimes(1);
    expect(below).toHaveBeenCalledWith(5, 6);
    pressPage();
    await Promise.resolve();
    expect(onOpenPlugin).toHaveBeenCalledTimes(1);
    Reflect.deleteProperty(document, "elementFromPoint");
  });

  it("starts no page animation while a button is held down, because the browser would lose that click", async () => {
    const user = userEvent.setup();
    const transition = vi.fn((run: () => void) => { run(); return { ready: Promise.resolve(), finished: Promise.resolve(), skipTransition: () => {} }; });
    Object.defineProperty(document, "startViewTransition", { configurable: true, value: transition });
    mockMarket([], [makeMarketPlugin(), makeMarketPlugin({ id: "other-page", name: "Other Page" })]);
    vi.spyOn(api, "installPlugin").mockImplementation(async (id) => makePlugin({ id, name: id }));
    const { onOpenPlugin } = renderPluginsView();
    await user.click((await screen.findAllByRole("button", { name: /Install/ }))[0]);
    fireEvent.pointerDown(document.body);
    const open = await screen.findByRole("button", { name: /Open/ });
    expect(transition).not.toHaveBeenCalled();
    fireEvent.pointerUp(document.body);
    fireEvent.click(open);
    expect(transition).toHaveBeenCalledTimes(1);
    expect(onOpenPlugin).toHaveBeenCalledTimes(1);
  });

  it("never passes a click during the page animation on to Remove or Install", async () => {
    const user = userEvent.setup();
    let end = () => {};
    const finished = new Promise<void>((resolve) => { end = resolve; });
    Object.defineProperty(document, "startViewTransition", { configurable: true, value: (run: () => void) => { run(); return { ready: Promise.resolve(), finished, skipTransition: () => end() }; } });
    mockMarket([], [makeMarketPlugin(), makeMarketPlugin({ id: "other-page", name: "Other Page" })]);
    const install = vi.spyOn(api, "installPlugin").mockResolvedValue(makePlugin());
    const { onOpenPlugin } = renderPluginsView();
    await user.click((await screen.findAllByRole("button", { name: /Install/ }))[0]);
    await screen.findByRole("heading", { name: "Installed" });
    for (const name of [/Remove/, /Install/]) {
      const below = vi.fn(() => screen.getByRole("button", { name }));
      Object.defineProperty(document, "elementFromPoint", { configurable: true, value: below });
      for (const kind of ["pointerdown", "click"]) fireEvent(document.documentElement, new MouseEvent(kind, { bubbles: true, button: 0 }));
      await act(async () => { await finished; });
    }
    expect(screen.queryByText("Remove Agent Office?")).not.toBeInTheDocument();
    expect(install).toHaveBeenCalledTimes(1);
    expect(onOpenPlugin).not.toHaveBeenCalled();
    Reflect.deleteProperty(document, "elementFromPoint");
  });
});
