import { describe, expect, it } from "vitest";
import { SchemanixVFS } from "@schemanix/core";
import { ShellSession } from "@schemanix/shell";
import {
  MediaWikiApiError,
  MediaWikiClient,
  MediaWikiCookieJar,
  MediaWikiDriver,
  SCHEMANIX_MW_API_USER_AGENT,
  SCHEMANIX_MW_USER_AGENT,
  formatOAuthBearerHeader,
  resolveSiteEndpointCandidates
} from "@schemanix/driver-mediawiki";

describe("@schemanix/driver-mediawiki (Milestone 1.1)", () => {
  it("resolves Wikimedia presets, language subdomains, direct api.php URLs, and probe candidates", () => {
    expect(resolveSiteEndpointCandidates(undefined)).toEqual({
      directEndpoint: "https://en.wikipedia.org/w/api.php"
    });
    expect(resolveSiteEndpointCandidates("fr.wikipedia")).toEqual({
      directEndpoint: "https://fr.wikipedia.org/w/api.php"
    });
    expect(resolveSiteEndpointCandidates("ja.wikipedia")).toEqual({
      directEndpoint: "https://ja.wikipedia.org/w/api.php"
    });
    expect(resolveSiteEndpointCandidates("wiktionary")).toEqual({
      directEndpoint: "https://en.wiktionary.org/w/api.php"
    });
    expect(resolveSiteEndpointCandidates("wikidata")).toEqual({
      directEndpoint: "https://www.wikidata.org/w/api.php"
    });
    expect(resolveSiteEndpointCandidates("commons")).toEqual({
      directEndpoint: "https://commons.wikimedia.org/w/api.php"
    });
    expect(resolveSiteEndpointCandidates("uesp")).toEqual({
      directEndpoint: "https://en.uesp.net/w/api.php"
    });
    expect(resolveSiteEndpointCandidates("https://wiki.example.org/api.php?foo=bar")).toEqual({
      directEndpoint: "https://wiki.example.org/api.php"
    });
    expect(resolveSiteEndpointCandidates("coppermind.net")).toEqual({
      probeCandidates: [
        "https://coppermind.net/w/api.php",
        "https://coppermind.net/api.php"
      ]
    });
    expect(() => resolveSiteEndpointCandidates("not-a-preset")).toThrow(
      /Unknown MediaWiki site preset/
    );
  });

  it("auto-probes /w/api.php -> /api.php and piggybacks getSiteInfo() without duplicate requests", async () => {
    const calls: string[] = [];
    const client = new MediaWikiClient({
      site: "coppermind.net",
      disableRateLimiting: true,
      fetchImpl: async (input) => {
        const url = String(input);
        calls.push(url);
        if (url.startsWith("https://coppermind.net/w/api.php")) {
          return new Response("Not Found", { status: 404 });
        }
        return new Response(
          JSON.stringify({
            query: {
              general: {
                sitename: "The Coppermind",
                dbname: "coppermind",
                lang: "en",
                base: "https://coppermind.net/wiki/Coppermind:Welcome",
                mainpage: "Coppermind:Welcome",
                generator: "MediaWiki 1.42.1",
                scriptpath: "",
                articlepath: "/wiki/$1",
                case: "first-letter"
              },
              namespaces: {
                "0": { id: 0, name: "", case: "first-letter", subpages: false, content: true },
                "14": { id: 14, name: "Category", canonical: "Category", subpages: false, content: false },
                "3000": { id: 3000, name: "Lore", canonical: "Lore", subpages: true, content: true }
              },
              namespacealiases: [{ id: 14, alias: "Cat" }]
            }
          }),
          { status: 200 }
        );
      }
    });

    const info = await client.getSiteInfo();
    expect(client.endpoint).toBe("https://coppermind.net/api.php");
    expect(calls).toHaveLength(2);
    expect(info.sitename).toBe("The Coppermind");
    expect(info.namespaces[3000]?.name).toBe("Lore");
    expect(info.namespaceByName["cat"]).toBe(14);

    // Cached siteinfo makes zero additional requests
    const cached = await client.getSiteInfo();
    expect(cached).toBe(info);
    expect(calls).toHaveLength(2);
  });

  it("sends Node User-Agent vs browser Api-User-Agent + CORS origin=*, surfaces API errors, and honors AbortSignal", async () => {
    let nodeHeaders: Headers | null = null;
    let nodeUrl = "";
    const nodeClient = new MediaWikiClient({
      site: "wikipedia",
      isBrowser: false,
      disableRateLimiting: true,
      fetchImpl: async (input, init) => {
        nodeUrl = String(input);
        nodeHeaders = new Headers(init?.headers);
        return new Response(
          JSON.stringify({ error: { code: "maxlag", info: "Waiting for replica lag" } }),
          { status: 200 }
        );
      }
    });

    await expect(nodeClient.request({ action: "query" })).rejects.toMatchObject({
      name: "MediaWikiApiError",
      code: "maxlag"
    } satisfies Partial<MediaWikiApiError>);
    expect(nodeHeaders!.get("user-agent")).toBe(SCHEMANIX_MW_USER_AGENT);
    expect(nodeUrl).not.toContain("origin=");

    let crossOriginUrl = "";
    let crossOriginHeaders: Headers | null = null;
    const browserCrossClient = new MediaWikiClient({
      site: "wikidata",
      isBrowser: true,
      browserOrigin: "https://en.wikipedia.org",
      disableRateLimiting: true,
      fetchImpl: async (input, init) => {
        crossOriginUrl = String(input);
        crossOriginHeaders = new Headers(init?.headers);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
    });

    await browserCrossClient.request({ action: "query" });
    expect(crossOriginUrl).toContain("origin=*");
    expect(crossOriginHeaders!.get("user-agent")).toBeNull();
    expect(crossOriginHeaders!.get("api-user-agent")).toBe(SCHEMANIX_MW_API_USER_AGENT);

    let sameOriginUrl = "";
    const browserSameClient = new MediaWikiClient({
      site: "wikipedia",
      isBrowser: true,
      browserOrigin: "https://en.wikipedia.org",
      disableRateLimiting: true,
      fetchImpl: async (input) => {
        sameOriginUrl = String(input);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
    });
    await browserSameClient.request({ action: "query" });
    expect(sameOriginUrl).not.toContain("origin=");

    const ac = new AbortController();
    ac.abort();
    await expect(nodeClient.request({ action: "query" }, { signal: ac.signal })).rejects.toMatchObject({
      code: "ABORTED"
    });
  });

  it("batches getPagesByTitle (50 per request) and getPagesById with clean metadata", async () => {
    const titleBatches: string[] = [];
    const client = new MediaWikiClient({
      site: "wikipedia",
      disableRateLimiting: true,
      fetchImpl: async (input) => {
        const u = new URL(String(input));
        const titlesParam = u.searchParams.get("titles");
        const pageidsParam = u.searchParams.get("pageids");
        if (titlesParam) {
          const list = titlesParam.split("|");
          titleBatches.push(String(list.length));
          return new Response(
            JSON.stringify({
              query: {
                normalized: [{ from: "Alan_Turing", to: "Alan Turing" }],
                pages: list.map((t, idx) =>
                  t === "MissingPage"
                    ? { ns: 0, title: "MissingPage", missing: true }
                    : {
                        pageid: 1000 + idx,
                        ns: 0,
                        title: t === "Alan_Turing" ? "Alan Turing" : t,
                        redirect: t === "AI",
                        length: 54321,
                        touched: "2026-11-01T12:00:00Z",
                        lastrevid: 999000 + idx,
                        extract: t === "Alan_Turing" ? "English mathematician." : undefined,
                        description: "Computer scientist",
                        pageprops: t === "Alan_Turing" ? { wikibase_item: "Q7251" } : undefined,
                        categories: [{ ns: 14, title: "Category:Cryptographers" }],
                        protection: [{ type: "edit", level: "autoconfirmed" }]
                      }
                )
              }
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            query: {
              pages: (pageidsParam ?? "").split("|").map((id) => ({
                pageid: Number(id),
                ns: 0,
                title: `Page ${id}`,
                lastrevid: 42
              }))
            }
          }),
          { status: 200 }
        );
      }
    });

    const titles = [
      "Alan_Turing",
      "AI",
      "MissingPage",
      ...Array.from({ length: 62 }, (_, i) => `Topic_${i + 1}`)
    ];
    const res = await client.getPagesByTitle(titles);
    expect(titleBatches).toEqual(["50", "15"]);
    expect(res.pages).toHaveLength(65);
    expect(res.normalizedMap["Alan_Turing"]).toBe("Alan Turing");
    expect(res.pages[0]).toMatchObject({
      pageid: 1000,
      title: "Alan Turing",
      wikibaseItem: "Q7251",
      extract: "English mathematician.",
      categories: ["Cryptographers"],
      protection: [{ type: "edit", level: "autoconfirmed" }]
    });
    expect(res.pages[1].redirect).toBe(true);
    expect(res.pages[2].missing).toBe(true);

    const byId = await client.getPagesById([1208]);
    expect(byId.pages).toHaveLength(1);
    expect(byId.pages[0]).toMatchObject({ pageid: 1208, title: "Page 1208" });

    expect(await client.getPagesByTitle([])).toEqual({
      pages: [],
      normalizedMap: {},
      redirectMap: {}
    });
  });

  it("exposes /site, /pages, sections/, revisions/, #REDIRECT symlinks, slash titles, and TextExtracts fallback", async () => {
    const apiLog: string[] = [];

    const pagesDb: Record<
      string,
      {
        pageid: number;
        ns: number;
        title: string;
        redirect?: boolean;
        redirectTo?: string;
        length: number;
        touched: string;
        lastrevid: number;
        extract?: string;
        source: string;
        html: string;
        wikibaseItem?: string;
        categories: string[];
        sections: Array<{ index: number; line: string; anchor: string; number: string; level: number; wikitext: string }>;
        links: Array<{ ns: number; title: string; exists: boolean }>;
        templates: Array<{ ns: number; title: string; exists: boolean }>;
        revisions: Array<{ revid: number; parentid: number; user: string; timestamp: string; size: number; comment: string; content: string }>;
      }
    > = {
      "Alan Turing": {
        pageid: 1208,
        ns: 0,
        title: "Alan Turing",
        length: 1234,
        touched: "2026-11-20T10:00:00Z",
        lastrevid: 1258491022,
        extract: "Alan Mathison Turing was an English mathematician and computer scientist.",
        source: "'''Alan Turing''' was a pioneer.\n== Early life and education ==\nBorn in Maida Vale.\n== Cryptanalysis ==\nWorked at Bletchley Park.\n",
        html: "<p><b>Alan Turing</b> was a pioneer.</p>",
        wikibaseItem: "Q7251",
        categories: ["British mathematicians", "Cryptographers"],
        sections: [
          {
            index: 1,
            line: "Early life and education",
            anchor: "Early_life_and_education",
            number: "1",
            level: 2,
            wikitext: "== Early life and education ==\nBorn in Maida Vale."
          },
          {
            index: 2,
            line: "Cryptanalysis",
            anchor: "Cryptanalysis",
            number: "2",
            level: 2,
            wikitext: "== Cryptanalysis ==\nWorked at Bletchley Park."
          }
        ],
        links: [{ ns: 0, title: "Bletchley Park", exists: true }],
        templates: [{ ns: 10, title: "Template:Infobox scientist", exists: true }],
        revisions: [
          {
            revid: 1258491022,
            parentid: 1258491000,
            user: "HistoryEditor",
            timestamp: "2026-11-20T10:00:00Z",
            size: 1234,
            comment: "Copyedit",
            content: "'''Alan Turing''' was a pioneer.\n== Early life and education ==\nBorn in Maida Vale.\n"
          }
        ]
      },
      AI: {
        pageid: 99,
        ns: 0,
        title: "AI",
        redirect: true,
        redirectTo: "Artificial intelligence",
        length: 36,
        touched: "2026-10-01T00:00:00Z",
        lastrevid: 500,
        source: "#REDIRECT [[Artificial intelligence]]",
        html: "",
        categories: [],
        sections: [],
        links: [],
        templates: [],
        revisions: []
      },
      "Artificial intelligence": {
        pageid: 100,
        ns: 0,
        title: "Artificial intelligence",
        length: 500,
        touched: "2026-11-15T00:00:00Z",
        lastrevid: 600,
        extract: "Intelligence demonstrated by machines.",
        source: "'''Artificial intelligence''' is machine intelligence.",
        html: "<p>Artificial intelligence</p>",
        categories: ["Cybernetics"],
        sections: [],
        links: [],
        templates: [],
        revisions: []
      },
      "TCP/IP": {
        pageid: 301,
        ns: 0,
        title: "TCP/IP",
        length: 400,
        touched: "2026-11-10T00:00:00Z",
        lastrevid: 701,
        extract: "The Internet protocol suite.",
        source: "'''TCP/IP''' is the Internet protocol suite.",
        html: "<p>TCP/IP</p>",
        categories: ["Internet protocols"],
        sections: [],
        links: [],
        templates: [],
        revisions: []
      },
      "OS/2": {
        pageid: 302,
        ns: 0,
        title: "OS/2",
        length: 350,
        touched: "2026-11-11T00:00:00Z",
        lastrevid: 702,
        // Intentionally omit `extract` to exercise TextExtracts-absent Wikitext stripping fallback!
        source:
          "{{Infobox OS|name=OS/2}}\n<!-- lead comment -->'''OS/2''' is a [[computer operating system|operating system]] created by [[IBM]].<ref>IBM 1987</ref>\n[[Category:Operating systems]]\n== History ==\nReleased in 1987.\n",
        html: "<p>OS/2</p>",
        categories: ["Operating systems"],
        sections: [],
        links: [],
        templates: [],
        revisions: []
      }
    };

    const client = new MediaWikiClient({
      endpoint: "https://mock.wiki/w/api.php",
      disableRateLimiting: true,
      fetchImpl: async (input) => {
        const u = new URL(String(input));
        const action = u.searchParams.get("action");
        const meta = u.searchParams.get("meta");
        const prop = u.searchParams.get("prop");
        const list = u.searchParams.get("list");
        apiLog.push(`${action}:${meta ?? prop ?? list ?? ""}`);

        if (meta === "siteinfo") {
          return new Response(
            JSON.stringify({
              query: {
                general: {
                  sitename: "MockWiki",
                  dbname: "mockwiki",
                  lang: "en",
                  base: "https://mock.wiki/wiki/Main_Page",
                  mainpage: "Main Page",
                  generator: "MediaWiki 1.43.0",
                  scriptpath: "/w",
                  articlepath: "/wiki/$1",
                  case: "first-letter"
                },
                namespaces: {
                  "0": { id: 0, name: "", content: true, subpages: false },
                  "1": { id: 1, name: "Talk", canonical: "Talk", content: false, subpages: true },
                  "14": { id: 14, name: "Category", canonical: "Category", content: false, subpages: false }
                }
              }
            }),
            { status: 200 }
          );
        }

        if (list === "random") {
          return new Response(
            JSON.stringify({
              query: { random: [{ id: 1208, ns: 0, title: "Alan Turing" }] }
            }),
            { status: 200 }
          );
        }

        if (action === "query" && u.searchParams.has("revids")) {
          const revid = Number(u.searchParams.get("revids"));
          for (const p of Object.values(pagesDb)) {
            const rev = p.revisions.find((r) => r.revid === revid);
            if (rev) {
              return new Response(
                JSON.stringify({
                  query: {
                    pages: [{ pageid: p.pageid, ns: p.ns, title: p.title, revisions: [rev] }]
                  }
                }),
                { status: 200 }
              );
            }
          }
          return new Response(
            JSON.stringify({ query: { badrevids: { [revid]: { revid } } } }),
            { status: 200 }
          );
        }

        if (action === "query" && u.searchParams.has("titles")) {
          const title = u.searchParams.get("titles")!;
          const redirects = u.searchParams.get("redirects") === "1";
          let rec = pagesDb[title];
          if (rec && redirects && rec.redirect && rec.redirectTo) {
            const targetRec = pagesDb[rec.redirectTo];
            return new Response(
              JSON.stringify({
                query: {
                  redirects: [{ from: title, to: rec.redirectTo }],
                  pages: [targetRec ?? { ns: 0, title: rec.redirectTo, missing: true }]
                }
              }),
              { status: 200 }
            );
          }
          if (!rec) {
            return new Response(
              JSON.stringify({ query: { pages: [{ ns: 0, title, missing: true }] } }),
              { status: 200 }
            );
          }
          if (prop === "revisions") {
            const rvprop = u.searchParams.get("rvprop") ?? "";
            const revs = rvprop.includes("content")
              ? rec.revisions.length > 0
                ? rec.revisions
                : [{ revid: rec.lastrevid, content: rec.source, timestamp: rec.touched }]
              : rec.revisions;
            return new Response(
              JSON.stringify({
                query: {
                  pages: [{ pageid: rec.pageid, ns: rec.ns, title: rec.title, revisions: revs }]
                }
              }),
              { status: 200 }
            );
          }
          return new Response(
            JSON.stringify({
              query: {
                pages: [
                  {
                    pageid: rec.pageid,
                    ns: rec.ns,
                    title: rec.title,
                    redirect: rec.redirect,
                    length: rec.length,
                    touched: rec.touched,
                    lastrevid: rec.lastrevid,
                    extract: rec.extract,
                    pageprops: rec.wikibaseItem ? { wikibase_item: rec.wikibaseItem } : undefined,
                    categories: rec.categories.map((c) => ({ ns: 14, title: `Category:${c}` }))
                  }
                ]
              }
            }),
            { status: 200 }
          );
        }

        if (action === "parse") {
          const title = u.searchParams.get("page")!;
          const rec = pagesDb[title];
          if (!rec) {
            return new Response(JSON.stringify({ error: { code: "missingtitle", info: "No page" } }), { status: 200 });
          }
          if (prop === "wikitext") {
            const secIdx = Number(u.searchParams.get("section"));
            const wt =
              secIdx === 0
                ? rec.source.split(/^==/m)[0]
                : rec.sections.find((s) => s.index === secIdx)?.wikitext ?? "";
            return new Response(JSON.stringify({ parse: { wikitext: wt } }), { status: 200 });
          }
          if (prop === "text") {
            return new Response(JSON.stringify({ parse: { text: rec.html } }), { status: 200 });
          }
          return new Response(
            JSON.stringify({
              parse: {
                pageid: rec.pageid,
                title: rec.title,
                revid: rec.lastrevid,
                sections: rec.sections.map((s) => ({
                  index: String(s.index),
                  line: s.line,
                  anchor: s.anchor,
                  number: s.number,
                  level: String(s.level)
                })),
                links: rec.links,
                templates: rec.templates
              }
            }),
            { status: 200 }
          );
        }

        return new Response(JSON.stringify({}), { status: 200 });
      }
    });

    const driver = new MediaWikiDriver({ client, activePage: "Alan Turing" });
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", driver);
    const session = new ShellSession({ vfs, color: false });

    // 1. / and /site (traversable JSON)
    const rootList = (await session.execute("ls -1 /")).stdout;
    expect(rootList).toContain("pages");
    expect(rootList).toContain("site");
    expect((await session.execute("json -r .sitename /site")).stdout.trim()).toBe("MockWiki");
    expect((await session.execute("cat /site/lang")).stdout.trim()).toBe("en");

    // 2. /pages E2BIG on cat, active symlink, random/
    await expect(vfs.readFile("/pages")).rejects.toMatchObject({ code: "E2BIG" });
    expect(await vfs.readlink("/pages/active")).toBe("/pages/Alan Turing");
    expect((await session.execute("ls -1N /pages/random")).stdout.trim()).toBe("Alan Turing");

    // 3. /pages/Alan Turing container & shallow ls (does NOT fetch parse/revisions)
    const callsBeforeLs = apiLog.length;
    const pageLs = await session.execute('ls -1 "/pages/Alan Turing"');
    expect(pageLs.exitCode).toBe(0);
    expect(pageLs.stdout).toContain("summary");
    expect(pageLs.stdout).toContain("sections");
    expect(pageLs.stdout).toContain("revisions");
    expect(pageLs.stdout).toContain("talk");
    expect(apiLog.slice(callsBeforeLs).some((c) => c.startsWith("parse:"))).toBe(false);

    expect((await session.execute('cat "/pages/Alan Turing/summary"')).stdout.trim()).toBe(
      "Alan Mathison Turing was an English mathematician and computer scientist."
    );
    expect(await vfs.stat("/pages/Alan Turing/summary")).toMatchObject({
      metadata: { extension: ".md" }
    });
    expect(await vfs.readlink("/pages/Alan Turing/talk")).toBe("/namespaces/Talk/Alan Turing");
    expect((await session.execute('cat "/pages/Alan Turing/links/0/title"')).stdout.trim()).toBe(
      "Bletchley Park"
    );

    // 4. sections/ lazy fetch
    const secLs = await session.execute('ls -1N "/pages/Alan Turing/sections"');
    expect(secLs.stdout).toBe("00 Lead\n01 Early life and education\n02 Cryptanalysis\n");
    const sec2 = await session.execute('cat "/pages/Alan Turing/sections/02 Cryptanalysis"');
    expect(sec2.stdout).toContain("Worked at Bletchley Park.");

    // 5. revisions/ metadata & immutable snapshot cache
    const revList = await session.execute('ls -1 "/pages/Alan Turing/revisions"');
    expect(revList.stdout.trim()).toBe("1258491022");
    const callsBeforeRev = apiLog.length;
    const rev1 = await vfs.readFile("/pages/Alan Turing/revisions/1258491022");
    expect(rev1).toContain("Born in Maida Vale.");
    const rev2 = await vfs.readFile("/pages/Alan Turing/revisions/1258491022");
    expect(rev2).toBe(rev1);
    expect(apiLog.length).toBe(callsBeforeRev + 1);

    // 6. #REDIRECT POSIX symlink
    const aiLstat = await vfs.lstat("/pages/AI");
    expect(aiLstat.type).toBe("symlink");
    expect(await vfs.readlink("/pages/AI")).toBe("/pages/Artificial intelligence");
    expect((await session.execute("cat /pages/AI/summary")).stdout.trim()).toBe(
      "Intelligence demonstrated by machines."
    );

    // 7. Slash titles (TCP/IP and OS/2 where OS does not exist) + TextExtracts fallback
    expect((await session.execute("cat /pages/TCP/IP/summary")).stdout.trim()).toBe(
      "The Internet protocol suite."
    );
    expect((await session.execute("cat '/pages/TCP∕IP/summary'")).stdout.trim()).toBe(
      "The Internet protocol suite."
    );
    const os2Summary = await session.execute("cat /pages/OS/2/summary");
    expect(os2Summary.exitCode).toBe(0);
    expect(os2Summary.stdout.trim()).toBe("OS/2 is a operating system created by IBM.");
    expect(os2Summary.stdout).not.toContain("Infobox");
    expect(os2Summary.stdout).not.toContain("History");

    const pagesListing = await session.execute("ls -1 /pages");
    expect(pagesListing.stdout).toContain("TCP∕IP");
    expect(pagesListing.stdout).toContain("OS∕2");

    // 8. POSIX error codes (ENOENT, EROFS)
    await expect(vfs.stat("/pages/DoesNotExist")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(vfs.stat("/pages/Alan Turing/sections/99 Nope")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(vfs.writeFile("/pages/Alan Turing/source", "x")).rejects.toMatchObject({ code: "EROFS" });
    await expect(vfs.unlink("/pages/Alan Turing/source")).rejects.toMatchObject({ code: "EROFS" });
    await expect(vfs.mkdir("/pages/NewDir")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(vfs.mkdir("/pages/NewDir/sub")).rejects.toMatchObject({ code: "EROFS" });
  });

  it("supports /categories, /namespaces, /search, completePath(), entity resolvers, and /home/<contributor>", async () => {
    const client = new MediaWikiClient({
      endpoint: "https://mock.wiki/w/api.php",
      disableRateLimiting: true,
      fetchImpl: async (input) => {
        const u = new URL(String(input));
        const action = u.searchParams.get("action");
        const meta = u.searchParams.get("meta");
        const list = u.searchParams.get("list");
        const prop = u.searchParams.get("prop");

        if (meta === "siteinfo") {
          return new Response(
            JSON.stringify({
              query: {
                general: {
                  sitename: "MockWiki",
                  dbname: "mockwiki",
                  lang: "en",
                  articlepath: "/wiki/$1"
                },
                namespaces: {
                  "0": { id: 0, name: "", content: true, subpages: false },
                  "1": { id: 1, name: "Talk", canonical: "Talk", content: false, subpages: true },
                  "2": { id: 2, name: "User", canonical: "User", content: false, subpages: true },
                  "3": { id: 3, name: "User talk", canonical: "User talk", content: false, subpages: true },
                  "14": { id: 14, name: "Category", canonical: "Category", content: false, subpages: false },
                  "3000": { id: 3000, name: "Lore", canonical: "Lore", content: true, subpages: true }
                }
              }
            }),
            { status: 200 }
          );
        }

        if (list === "categorymembers") {
          return new Response(
            JSON.stringify({
              query: {
                categorymembers: [
                  { pageid: 9001, ns: 14, title: "Category:Computer scientists", type: "subcat" },
                  { pageid: 1208, ns: 0, title: "Alan Turing", type: "page" }
                ]
              }
            }),
            { status: 200 }
          );
        }

        if (list === "search") {
          return new Response(
            JSON.stringify({
              query: {
                search: [
                  {
                    pageid: 1208,
                    ns: 0,
                    title: "Alan Turing",
                    wordcount: 5000,
                    snippet: "<b>Alan</b> Turing was an English mathematician"
                  }
                ]
              }
            }),
            { status: 200 }
          );
        }

        if (list === "prefixsearch") {
          const ns = Number(u.searchParams.get("psnamespace") ?? "0");
          const pfx = u.searchParams.get("pssearch") ?? "";
          if (ns === 14 && pfx.startsWith("Cryp")) {
            return new Response(
              JSON.stringify({ query: { prefixsearch: [{ pageid: 50, ns: 14, title: "Category:Cryptographers" }] } }),
              { status: 200 }
            );
          }
          return new Response(
            JSON.stringify({
              query: {
                prefixsearch: [
                  { pageid: 1208, ns: 0, title: "Alan Turing" },
                  { pageid: 1209, ns: 0, title: "Alan Kay" }
                ]
              }
            }),
            { status: 200 }
          );
        }

        if (list === "recentchanges") {
          return new Response(
            JSON.stringify({
              query: {
                recentchanges: [
                  { pageid: 1208, revid: 1258491022, ns: 0, title: "Alan Turing", user: "HistoryEditor" }
                ]
              }
            }),
            { status: 200 }
          );
        }

        if (list === "users|usercontribs") {
          return new Response(
            JSON.stringify({
              query: {
                users: [
                  {
                    userid: 77,
                    name: "HistoryEditor",
                    editcount: 420,
                    registration: "2020-01-01T00:00:00Z",
                    groups: ["*", "user", "autoconfirmed"]
                  }
                ],
                usercontribs: [
                  { pageid: 1208, revid: 1258491022, ns: 0, title: "Alan Turing", comment: "Copyedit" }
                ]
              }
            }),
            { status: 200 }
          );
        }

        if (list === "allpages") {
          return new Response(
            JSON.stringify({
              query: {
                allpages: [{ pageid: 8801, ns: 2, title: "User:HistoryEditor/sandbox" }]
              }
            }),
            { status: 200 }
          );
        }

        if (action === "query" && u.searchParams.has("pageids")) {
          const id = Number(u.searchParams.get("pageids"));
          if (id === 1208) {
            return new Response(
              JSON.stringify({
                query: {
                  pages: [
                    {
                      pageid: 1208,
                      ns: 0,
                      title: "Alan Turing",
                      extract: "English mathematician.",
                      revisions: [{ revid: 1258491022, user: "HistoryEditor" }]
                    }
                  ]
                }
              }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({ query: { pages: [{ pageid: id, missing: true }] } }), { status: 200 });
        }

        if (action === "query" && u.searchParams.has("titles")) {
          const title = u.searchParams.get("titles")!;
          if (prop === "revisions") {
            const contentMap: Record<string, string> = {
              "Category:Cryptographers": "People who study cryptography.",
              "Talk:Alan Turing": "== Bletchley Park ==\nVerified source.",
              "User:HistoryEditor": "I edit computer science history.",
              "User talk:HistoryEditor": "Welcome to MockWiki!",
              "User:HistoryEditor/sandbox": "Draft notes."
            };
            const wt = contentMap[title];
            if (wt === undefined) {
              return new Response(JSON.stringify({ query: { pages: [{ title, missing: true }] } }), { status: 200 });
            }
            return new Response(
              JSON.stringify({
                query: { pages: [{ pageid: 500, title, revisions: [{ revid: 501, user: "HistoryEditor", content: wt }] }] }
              }),
              { status: 200 }
            );
          }
          if (title === "Alan Turing") {
            return new Response(
              JSON.stringify({
                query: {
                  pages: [
                    {
                      pageid: 1208,
                      ns: 0,
                      title: "Alan Turing",
                      extract: "English mathematician.",
                      revisions: [{ revid: 1258491022, user: "HistoryEditor" }]
                    }
                  ]
                }
              }),
              { status: 200 }
            );
          }
          if (title === "Category:Cryptographers") {
            return new Response(
              JSON.stringify({
                query: { pages: [{ pageid: 50, ns: 14, title: "Category:Cryptographers" }] }
              }),
              { status: 200 }
            );
          }
          if (title === "Talk:Alan Turing") {
            return new Response(
              JSON.stringify({
                query: { pages: [{ pageid: 1209, ns: 1, title: "Talk:Alan Turing" }] }
              }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({ query: { pages: [{ title, missing: true }] } }), { status: 200 });
        }

        return new Response(JSON.stringify({}), { status: 200 });
      }
    });

    const driver = new MediaWikiDriver({ client });
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", driver);
    const session = new ShellSession({ vfs, color: false });

    // 1. Root & /categories traversal
    const rootLs = await session.execute("ls -1 /");
    expect(rootLs.stdout).toBe("bin\ncategories\netc\nhome\nnamespaces\npages\nsearch\nsite\nusers\n");

    expect((await session.execute('cat "/categories/Cryptographers/pages/Alan Turing/summary"')).stdout.trim()).toBe(
      "English mathematician."
    );
    expect(await vfs.readlink("/categories/Cryptographers/subcategories/Computer scientists")).toBe(
      "/categories/Computer scientists"
    );

    // 2. /namespaces & /pages/<Title>/talk round-trip
    const nsLs = await session.execute("ls -1N /namespaces");
    expect(nsLs.stdout).toContain("Talk");
    expect(nsLs.stdout).toContain("Lore");
    expect((await session.execute('cat "/pages/Alan Turing/talk/source"')).stdout).toContain(
      "Verified source."
    );

    // 3. /search/{recent,query,prefix,by-id}
    expect((await session.execute("ls -1N /search/recent")).stdout.trim()).toBe("Alan Turing");
    expect((await session.execute("ls -1N /search/query/turing")).stdout.trim()).toBe("Alan Turing");
    expect((await session.execute("ls -1N /search/prefix/Alan")).stdout).toBe("Alan Kay\nAlan Turing\n");
    expect(await vfs.readlink("/search/by-id/1208")).toBe("/pages/Alan Turing");
    expect((await session.execute("cat /search/by-id/1208/title")).stdout.trim()).toBe("Alan Turing");

    // 4. Live completePath() on /pages and /categories
    const pageComp = await session.complete("cd /pages/Alan");
    expect(pageComp.completions).toEqual(["/pages/Alan\\ Kay/", "/pages/Alan\\ Turing/"]);
    const catComp = await session.complete("cd /categories/Cryp");
    expect(catComp.completions).toEqual(["/categories/Cryptographers/"]);

    // 5. Entity resolvers (idof, pathof <id>, pathof <url>, ownerof, cd -o) & /home/<contributor>
    expect((await session.execute('idof "/pages/Alan Turing"')).stdout.trim()).toBe("1208");
    expect((await session.execute("pathof 1208")).stdout.trim()).toBe("/pages/Alan Turing");
    expect((await session.execute("pathof https://mock.wiki/wiki/Alan_Turing")).stdout.trim()).toBe(
      "/pages/Alan Turing"
    );
    expect((await session.execute('ownerof "/pages/Alan Turing"')).stdout.trim()).toBe(
      "/home/HistoryEditor"
    );

    const cdOwner = await session.execute('cd -o "/pages/Alan Turing"');
    expect(cdOwner.exitCode).toBe(0);
    expect(session.cwd).toBe("/home/HistoryEditor");
    expect((await session.execute("json -r .editcount profile")).stdout.trim()).toBe("420");
    expect((await session.execute("cat source")).stdout.trim()).toBe("I edit computer science history.");
    expect((await session.execute("cat talk")).stdout.trim()).toBe("Welcome to MockWiki!");
    expect((await session.execute("ls -1 subpages")).stdout.trim()).toBe("sandbox");
    expect((await session.execute("json -r '.[0].title' contributions")).stdout.trim()).toBe("Alan Turing");
  });
});

describe("@schemanix/driver-mediawiki (Milestone 2.1 — Wikibase / Wikidata)", () => {
  it("exposes /pages/<Title>/wikidata, /wikidata/<QID>, JSON-tree traversal, and originof/pathof resolvers", async () => {
    const wbCalls: string[] = [];

    const entitiesDb: Record<string, Record<string, unknown>> = {
      Q7251: {
        id: "Q7251",
        type: "item",
        modified: "2026-11-25T12:00:00Z",
        labels: {
          en: { language: "en", value: "Alan Turing" },
          fr: { language: "fr", value: "Alan Turing" }
        },
        descriptions: {
          en: { language: "en", value: "English mathematician and computer scientist" }
        },
        aliases: {
          en: [{ language: "en", value: "Alan Mathison Turing" }]
        },
        claims: {
          P31: [
            {
              id: "Q7251$1",
              type: "statement",
              rank: "normal",
              mainsnak: {
                snaktype: "value",
                property: "P31",
                datatype: "wikibase-item",
                datavalue: {
                  type: "wikibase-entityid",
                  value: { "entity-type": "item", "numeric-id": 5, id: "Q5" }
                }
              }
            }
          ],
          P569: [
            {
              id: "Q7251$2",
              type: "statement",
              rank: "preferred",
              mainsnak: {
                snaktype: "value",
                property: "P569",
                datatype: "time",
                datavalue: {
                  type: "time",
                  value: { time: "+1912-06-23T00:00:00Z", precision: 11 }
                }
              }
            }
          ]
        },
        sitelinks: {
          enwiki: { site: "enwiki", title: "Alan Turing" },
          frwiki: { site: "frwiki", title: "Alan Turing" }
        }
      },
      Q23899: {
        id: "Q23899",
        type: "item",
        modified: "2026-11-20T00:00:00Z",
        labels: { en: { language: "en", value: "OS/2" } },
        descriptions: { en: { language: "en", value: "Operating system by IBM and Microsoft" } },
        claims: {
          P31: [
            {
              id: "Q23899$1",
              type: "statement",
              rank: "normal",
              mainsnak: {
                snaktype: "value",
                property: "P31",
                datatype: "wikibase-item",
                datavalue: {
                  type: "wikibase-entityid",
                  value: { "entity-type": "item", "numeric-id": 9135, id: "Q9135" }
                }
              }
            }
          ]
        },
        sitelinks: { enwiki: { site: "enwiki", title: "OS/2" } }
      },
      Q42: {
        id: "Q42",
        type: "item",
        modified: "2026-11-10T00:00:00Z",
        labels: { en: { language: "en", value: "Douglas Adams" } },
        descriptions: { en: { language: "en", value: "English author and humorist" } },
        claims: {},
        sitelinks: {}
      },
      Q7251000: {
        id: "Q7251",
        redirects: { from: "Q7251000", to: "Q7251" },
        type: "item",
        modified: "2026-11-25T12:00:00Z",
        labels: { en: { language: "en", value: "Alan Turing" } },
        descriptions: {
          en: { language: "en", value: "English mathematician and computer scientist" }
        },
        claims: {},
        sitelinks: { enwiki: { site: "enwiki", title: "Alan Turing" } }
      }
    };

    const labelDb: Record<string, string> = {
      P31: "instance of",
      P569: "date of birth",
      Q5: "human",
      Q9135: "operating system"
    };

    const client = new MediaWikiClient({
      site: "wikipedia",
      disableRateLimiting: true,
      fetchImpl: async (input) => {
        const u = new URL(String(input));
        const action = u.searchParams.get("action");
        const meta = u.searchParams.get("meta");

        if (u.hostname === "www.wikidata.org" && action === "wbgetentities") {
          const ids = (u.searchParams.get("ids") ?? "").split("|").filter(Boolean);
          const props = u.searchParams.get("props") ?? "";
          wbCalls.push(`${props}:${ids.join(",")}`);
          const entities: Record<string, unknown> = {};
          for (const id of ids) {
            if (props === "labels") {
              entities[id] = labelDb[id]
                ? { id, labels: { en: { language: "en", value: labelDb[id] } } }
                : { id, missing: "" };
            } else {
              entities[id] = entitiesDb[id] ?? { id, missing: "" };
            }
          }
          return new Response(JSON.stringify({ entities, success: 1 }), { status: 200 });
        }

        if (meta === "siteinfo") {
          return new Response(
            JSON.stringify({
              query: {
                general: {
                  sitename: "Wikipedia",
                  dbname: "enwiki",
                  lang: "en",
                  articlepath: "/wiki/$1"
                },
                namespaces: {
                  "0": { id: 0, name: "", content: true, subpages: false },
                  "1": { id: 1, name: "Talk", canonical: "Talk", content: false, subpages: true },
                  "14": { id: 14, name: "Category", canonical: "Category", content: false, subpages: false }
                }
              }
            }),
            { status: 200 }
          );
        }

        if (action === "query" && u.searchParams.has("titles")) {
          const title = u.searchParams.get("titles")!;
          if (title === "Alan Turing") {
            return new Response(
              JSON.stringify({
                query: {
                  pages: [
                    {
                      pageid: 1208,
                      ns: 0,
                      title: "Alan Turing",
                      extract: "English mathematician.",
                      pageprops: { wikibase_item: "Q7251" }
                    }
                  ]
                }
              }),
              { status: 200 }
            );
          }
          if (title === "OS/2") {
            return new Response(
              JSON.stringify({
                query: {
                  pages: [
                    {
                      pageid: 302,
                      ns: 0,
                      title: "OS/2",
                      extract: "Operating system.",
                      pageprops: { wikibase_item: "Q23899" }
                    }
                  ]
                }
              }),
              { status: 200 }
            );
          }
          return new Response(
            JSON.stringify({ query: { pages: [{ ns: 0, title, missing: true }] } }),
            { status: 200 }
          );
        }

        return new Response(JSON.stringify({}), { status: 200 });
      }
    });

    const driver = new MediaWikiDriver({ client });
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", driver);
    const session = new ShellSession({ vfs, color: false });

    // 1. Root lists wikidata/ for Wikimedia sites; shallow ls on page does NOT call wbgetentities
    expect((await session.execute("ls -1 /")).stdout).toContain("wikidata");
    const pageLs = await session.execute('ls -1 "/pages/Alan Turing"');
    expect(pageLs.stdout).toContain("wikidata");
    expect(wbCalls).toHaveLength(0);

    // 2. Reading /pages/Alan Turing/wikidata fetches entity + single batched label enrichment
    expect((await session.execute('json -r .label "/pages/Alan Turing/wikidata"')).stdout.trim()).toBe(
      "Alan Turing"
    );
    expect(wbCalls).toHaveLength(2);
    expect((await session.execute('cat -y "/pages/Alan Turing/wikidata"')).stdout).toContain(
      "label: Alan Turing"
    );
    // Cached on repeat read
    expect(wbCalls).toHaveLength(2);

    // 3. JSON-tree traversal under claims/ (including literal-slash title /pages/OS/2/wikidata/claims/...)
    const cdClaims = await session.execute('cd "/pages/Alan Turing/wikidata/claims"');
    expect(cdClaims.exitCode).toBe(0);
    const claimsList = (await session.execute("ls -1")).stdout;
    expect(claimsList).toContain("instance_of");
    expect(claimsList).toContain("date_of_birth");
    expect((await session.execute("cat date_of_birth/0/value")).stdout.trim()).toBe("1912-06-23");
    expect((await session.execute("cat instance_of/0/value")).stdout.trim()).toBe("human");
    expect((await session.execute("cat instance_of/0/entityId")).stdout.trim()).toBe("Q5");
    await session.execute("cd /");

    expect(
      (await session.execute("cat /pages/OS/2/wikidata/claims/instance_of/0/value")).stdout.trim()
    ).toBe("operating system");

    // 4. Direct /wikidata scope, E2BIG, visited listing, redirect symlink, and ENOENT
    await expect(vfs.readFile("/wikidata")).rejects.toMatchObject({ code: "E2BIG" });
    expect((await session.execute("json -r .description /wikidata/Q7251")).stdout.trim()).toBe(
      "English mathematician and computer scientist"
    );
    expect((await session.execute("idof /wikidata/Q7251")).stdout.trim()).toBe("Q7251");
    expect((await session.execute("ls -1 /wikidata")).stdout).toContain("Q7251");
    expect(await vfs.readlink("/wikidata/Q7251000")).toBe("/wikidata/Q7251");
    expect((await session.execute("cat /wikidata/Q7251000/label")).stdout.trim()).toBe("Alan Turing");
    await expect(vfs.stat("/wikidata/Q999999")).rejects.toMatchObject({ code: "ENOENT" });

    // 5. originof & pathof QID / Wikidata URL resolvers
    expect((await session.execute('originof "/pages/Alan Turing"')).stdout.trim()).toBe(
      "/wikidata/Q7251"
    );
    expect((await session.execute('originof "/pages/Alan Turing/summary"')).stdout.trim()).toBe(
      "/wikidata/Q7251"
    );
    expect((await session.execute("pathof Q7251")).stdout.trim()).toBe("/pages/Alan Turing");
    expect((await session.execute("pathof q7251")).stdout.trim()).toBe("/pages/Alan Turing");
    expect((await session.execute("pathof Q42")).stdout.trim()).toBe("/wikidata/Q42");
    expect(
      (await session.execute("pathof https://www.wikidata.org/entity/Q7251")).stdout.trim()
    ).toBe("/pages/Alan Turing");
  });

  it("supports direct wikidata.org mode and browser cross-origin origin=* for Wikidata lookups", async () => {
    const requestedUrls: string[] = [];

    const wbClient = new MediaWikiClient({
      site: "wikidata",
      isBrowser: true,
      authenticated: true,
      browserOrigin: "https://en.wikipedia.org",
      disableRateLimiting: true,
      fetchImpl: async (input) => {
        const url = String(input);
        requestedUrls.push(url);
        const u = new URL(url);
        if (u.searchParams.get("meta") === "siteinfo") {
          return new Response(
            JSON.stringify({
              query: {
                general: {
                  sitename: "Wikidata",
                  dbname: "wikidatawiki",
                  lang: "en",
                  articlepath: "/wiki/$1"
                },
                namespaces: {
                  "0": { id: 0, name: "", content: true, subpages: false }
                }
              }
            }),
            { status: 200 }
          );
        }
        if (u.searchParams.get("titles") === "Q7251") {
          return new Response(
            JSON.stringify({
              query: {
                pages: [
                  {
                    pageid: 8000,
                    ns: 0,
                    title: "Q7251",
                    contentmodel: "wikibase-item"
                  }
                ]
              }
            }),
            { status: 200 }
          );
        }
        if (u.searchParams.get("action") === "wbgetentities") {
          return new Response(
            JSON.stringify({
              entities: {
                Q7251: {
                  id: "Q7251",
                  type: "item",
                  labels: { en: { language: "en", value: "Alan Turing" } },
                  descriptions: { en: { language: "en", value: "British mathematician" } },
                  claims: {},
                  sitelinks: { enwiki: { site: "enwiki", title: "Alan Turing" } }
                }
              }
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }
    });

    const driver = new MediaWikiDriver({ client: wbClient });
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", driver);

    const entries = await vfs.readdir("/pages/Q7251");
    expect(entries.some((e) => e.name === "wikidata")).toBe(true);
    const raw = await vfs.readFile("/pages/Q7251/wikidata", "utf-8");
    expect(JSON.parse(String(raw))).toMatchObject({
      id: "Q7251",
      label: "Alan Turing",
      description: "British mathematician"
    });
    expect(requestedUrls.every((u) => u.includes("origin=*"))).toBe(true);
  });
});

describe("@schemanix/driver-mediawiki (Milestone 2.2 — statColumns, flagBadges & man mediawiki)", () => {
  it("supports ls -lH -O, ls -v, ls -s, ls -w filtering, and man mediawiki / wikipedia", async () => {
    const pagesDb: Record<
      string,
      {
        pageid: number;
        ns: number;
        title: string;
        redirect?: boolean;
        redirectTo?: string;
        length: number;
        touched: string;
        lastrevid: number;
        watchers?: number;
        wikibaseItem?: string;
        categories: string[];
        protection: Array<{ type: string; level: string }>;
        lastrevUser: string;
      }
    > = {
      "Alan Turing": {
        pageid: 1208,
        ns: 0,
        title: "Alan Turing",
        length: 120_000,
        touched: "2026-11-20T10:00:00Z",
        lastrevid: 1258491022,
        watchers: 2450,
        wikibaseItem: "Q7251",
        categories: ["Cryptographers", "British mathematicians"],
        protection: [{ type: "edit", level: "autoconfirmed" }],
        lastrevUser: "HistoryEditor"
      },
      Earth: {
        pageid: 9228,
        ns: 0,
        title: "Earth",
        length: 250_000,
        touched: "2026-11-22T12:00:00Z",
        lastrevid: 1259000001,
        watchers: 5800,
        wikibaseItem: "Q2",
        categories: ["Planets"],
        protection: [{ type: "edit", level: "sysop" }],
        lastrevUser: "PlanetEditor"
      },
      AI: {
        pageid: 99,
        ns: 0,
        title: "AI",
        redirect: true,
        redirectTo: "Artificial intelligence",
        length: 36,
        touched: "2026-10-01T00:00:00Z",
        lastrevid: 500,
        watchers: 120,
        categories: [],
        protection: [],
        lastrevUser: "RedirectBot"
      },
      "Artificial intelligence": {
        pageid: 100,
        ns: 0,
        title: "Artificial intelligence",
        length: 80_000,
        touched: "2026-11-15T00:00:00Z",
        lastrevid: 600,
        watchers: 950,
        wikibaseItem: "Q11660",
        categories: ["Cybernetics"],
        protection: [],
        lastrevUser: "AIEditor"
      }
    };

    const client = new MediaWikiClient({
      site: "wikipedia",
      disableRateLimiting: true,
      fetchImpl: async (input) => {
        const u = new URL(String(input));
        const action = u.searchParams.get("action");
        const meta = u.searchParams.get("meta");
        if (meta === "siteinfo") {
          return new Response(
            JSON.stringify({
              query: {
                general: { sitename: "Wikipedia", dbname: "enwiki", lang: "en", articlepath: "/wiki/$1" },
                namespaces: {
                  "0": { id: 0, name: "", content: true, subpages: false },
                  "1": { id: 1, name: "Talk", canonical: "Talk", content: false, subpages: true },
                  "14": { id: 14, name: "Category", canonical: "Category", content: false, subpages: false }
                }
              }
            }),
            { status: 200 }
          );
        }
        if (u.searchParams.get("list") === "random") {
          return new Response(
            JSON.stringify({ query: { random: [{ id: 1208, ns: 0, title: "Alan Turing" }] } }),
            { status: 200 }
          );
        }
        if (action === "query" && u.searchParams.has("titles")) {
          const title = u.searchParams.get("titles")!;
          const rec = pagesDb[title];
          if (!rec) {
            return new Response(
              JSON.stringify({ query: { pages: [{ ns: 0, title, missing: true }] } }),
              { status: 200 }
            );
          }
          if (u.searchParams.get("redirects") === "1" && rec.redirect && rec.redirectTo) {
            const targetRec = pagesDb[rec.redirectTo];
            return new Response(
              JSON.stringify({
                query: {
                  redirects: [{ from: title, to: rec.redirectTo }],
                  pages: [targetRec]
                }
              }),
              { status: 200 }
            );
          }
          return new Response(
            JSON.stringify({
              query: {
                pages: [
                  {
                    pageid: rec.pageid,
                    ns: rec.ns,
                    title: rec.title,
                    redirect: rec.redirect,
                    length: rec.length,
                    touched: rec.touched,
                    lastrevid: rec.lastrevid,
                    watchers: rec.watchers,
                    pageprops: rec.wikibaseItem ? { wikibase_item: rec.wikibaseItem } : undefined,
                    categories: rec.categories.map((c) => ({ ns: 14, title: `Category:${c}` })),
                    protection: rec.protection,
                    revisions: [{ revid: rec.lastrevid, user: rec.lastrevUser }]
                  }
                ]
              }
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }
    });

    const driver = new MediaWikiDriver({ client });
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", driver);
    const session = new ShellSession({ vfs, color: false });

    // Visit pages so /pages listing contains them
    await vfs.stat("/pages/Alan Turing");
    await vfs.stat("/pages/Earth");
    await vfs.stat("/pages/Artificial intelligence");

    // 1. ls -lH -O rev,watchers,ns,qid,flags /pages
    const lsCols = await session.execute("ls -lH -O rev,watchers,ns,qid,flags /pages");
    expect(lsCols.exitCode).toBe(0);
    expect(lsCols.stdout).toContain("1258491022");
    expect(lsCols.stdout).toContain("2.5K");
    expect(lsCols.stdout).toContain("Q7251");
    expect(lsCols.stdout).toContain("semi");
    expect(lsCols.stdout).toContain("sysop");

    // 2. ls -v auto-discovers driver columns + header without duplicate raw columns
    const lsVerbose = await session.execute("ls -v /pages");
    expect(lsVerbose.exitCode).toBe(0);
    expect(lsVerbose.stdout).toContain("REV");
    expect(lsVerbose.stdout).toContain("WATCH");
    expect(lsVerbose.stdout).toContain("NS");
    expect(lsVerbose.stdout).toContain("QID");
    expect(lsVerbose.stdout).toContain("FLAGS");
    expect(lsVerbose.stdout).toContain("TAGS");

    // 3. ls -s watchers & +watchers
    const sortDesc = await session.execute("ls -1N -s watchers -w 'watchers>=1' /pages");
    expect(sortDesc.stdout).toBe("Earth\nAlan Turing\nArtificial intelligence\n");
    const sortAsc = await session.execute("ls -1N -s +watchers -w 'watchers>=1' /pages");
    expect(sortAsc.stdout).toBe("Artificial intelligence\nAlan Turing\nEarth\n");

    // 4. ls -w flag & metric filters, plus redirect symlink flags
    expect((await session.execute("ls -1N -w semi /pages")).stdout.trim()).toBe("Alan Turing");
    expect((await session.execute("ls -1N -w sysop /pages")).stdout.trim()).toBe("Earth");
    expect((await session.execute("ls -1N -w 'watchers>=1k' /pages")).stdout).toBe(
      "Alan Turing\nEarth\n"
    );
    const aiCols = await session.execute("ls -ld -O rev,flags /pages/AI");
    expect(aiCols.stdout).toContain("redir");
    expect(aiCols.stdout).toContain("500");

    // 5. man mediawiki, man -j mediawiki, and man wikipedia
    const manText = await session.execute("man mediawiki");
    expect(manText.exitCode).toBe(0);
    expect(manText.stdout).toContain("mediawiki - Universal MediaWiki Action API");
    expect(manText.stdout).toContain("ls -lH -O rev,watchers,qid,flags /pages");

    const manJson = await session.execute("man -j mediawiki");
    expect(manJson.exitCode).toBe(0);
    expect(JSON.parse(manJson.stdout)).toMatchObject({ name: "mediawiki" });

    const manAlias = await session.execute("man wikipedia");
    expect(manAlias.exitCode).toBe(0);
    expect(manAlias.stdout).toContain("wikipedia - Universal MediaWiki Action API");
  });
});

describe("@schemanix/driver-mediawiki (Milestone 4.1 — Auth Transports & resolveHomeDirectory)", () => {
  it("returns null with zero network calls in anonymous CLI mode", async () => {
    let fetchCalls = 0;
    const client = new MediaWikiClient({
      site: "wikipedia",
      isBrowser: false,
      disableRateLimiting: true,
      fetchImpl: async () => {
        fetchCalls++;
        return new Response(JSON.stringify({}), { status: 200 });
      }
    });
    const driver = new MediaWikiDriver({ client });
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", driver);

    expect(await vfs.resolveHomeDirectory()).toBeNull();
    expect(fetchCalls).toBe(0);
  });

  it("supports OAuth2 Bearer headers scoped to primary origin and resolves brand-new 0-edit user home", async () => {
    expect(formatOAuthBearerHeader("  Bearer my-tok  ")).toBe("Bearer my-tok");

    const authHeadersSeen: Array<{ host: string; auth: string | null }> = [];
    const client = new MediaWikiClient({
      site: "wikipedia",
      isBrowser: false,
      oauthToken: "secret-oauth-token",
      disableRateLimiting: true,
      fetchImpl: async (input, init) => {
        const u = new URL(String(input));
        const headers = new Headers(init?.headers);
        authHeadersSeen.push({ host: u.hostname, auth: headers.get("authorization") });

        if (u.hostname === "www.wikidata.org") {
          return new Response(
            JSON.stringify({
              entities: {
                Q7251: {
                  id: "Q7251",
                  type: "item",
                  labels: { en: { language: "en", value: "Alan Turing" } },
                  claims: {},
                  sitelinks: {}
                }
              }
            }),
            { status: 200 }
          );
        }

        if (u.searchParams.get("meta") === "siteinfo") {
          return new Response(
            JSON.stringify({
              query: {
                general: { sitename: "Wikipedia", dbname: "enwiki", lang: "en", articlepath: "/wiki/$1" },
                namespaces: {
                  "0": { id: 0, name: "", content: true, subpages: false },
                  "2": { id: 2, name: "User", canonical: "User", content: false, subpages: true },
                  "3": { id: 3, name: "User talk", canonical: "User talk", content: false, subpages: true }
                }
              }
            }),
            { status: 200 }
          );
        }

        if (u.searchParams.get("meta") === "userinfo") {
          return new Response(
            JSON.stringify({
              query: {
                userinfo: {
                  id: 42,
                  name: "Viosca",
                  editcount: 0,
                  groups: ["*", "user", "autoconfirmed"],
                  rights: ["read", "edit"]
                }
              }
            }),
            { status: 200 }
          );
        }

        if (u.searchParams.get("list") === "users|usercontribs") {
          return new Response(
            JSON.stringify({
              query: {
                users: [{ name: "Viosca", missing: true }],
                usercontribs: []
              }
            }),
            { status: 200 }
          );
        }

        return new Response(JSON.stringify({}), { status: 200 });
      }
    });

    const driver = new MediaWikiDriver({ client });
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", driver);

    const home = await vfs.resolveHomeDirectory();
    expect(home).toEqual({ username: "Viosca", homePath: "/home/Viosca" });

    // Brand-new 0-edit user still gets /home/Viosca/profile
    const session = new ShellSession({ vfs, color: false });
    session.setHomeUser(home!.username);
    expect(session.cwd).toBe("/home/Viosca");
    expect((await session.execute("json -r .name profile")).stdout.trim()).toBe("Viosca");

    // Primary wiki got Bearer token; cross-origin Wikidata did NOT
    await vfs.readFile("/wikidata/Q7251");
    expect(authHeadersSeen.filter((h) => h.host === "en.wikipedia.org").every((h) => h.auth === "Bearer secret-oauth-token")).toBe(true);
    expect(authHeadersSeen.filter((h) => h.host === "www.wikidata.org").every((h) => h.auth === null)).toBe(true);
  });

  it("supports CLI BotPassword login with MediaWikiCookieJar, strips @Bot suffix via userinfo, and surfaces login failures", async () => {
    const jar = new MediaWikiCookieJar();
    const requestCookies: Array<{ host: string; action: string | null; cookie: string | null }> = [];
    let loggedInSession = false;

    const client = new MediaWikiClient({
      site: "wikipedia",
      isBrowser: false,
      username: "Viosca@Schemanix",
      password: "bot-password-123",
      cookieJar: jar,
      disableRateLimiting: true,
      fetchImpl: async (input, init) => {
        const u = new URL(String(input));
        const headers = new Headers(init?.headers);
        const bodyParams = typeof init?.body === "string" ? new URLSearchParams(init.body) : null;
        const action = bodyParams?.get("action") ?? u.searchParams.get("action");
        requestCookies.push({ host: u.hostname, action, cookie: headers.get("cookie") });

        if (u.hostname === "www.wikidata.org") {
          return new Response(
            JSON.stringify({
              entities: {
                Q7251: { id: "Q7251", type: "item", labels: { en: { language: "en", value: "Alan Turing" } }, claims: {}, sitelinks: {} }
              }
            }),
            { status: 200 }
          );
        }

        if (u.searchParams.get("meta") === "tokens" && u.searchParams.get("type") === "login") {
          return new Response(
            JSON.stringify({ query: { tokens: { logintoken: "tok-login-xyz+\\" } } }),
            {
              status: 200,
              headers: {
                "set-cookie": "enwikiSession=sess123; Path=/; HttpOnly"
              }
            }
          );
        }

        if (action === "login" && init?.method === "POST") {
          expect(headers.get("cookie")).toContain("enwikiSession=sess123");
          expect(bodyParams?.get("lgname")).toBe("Viosca@Schemanix");
          expect(bodyParams?.get("lgpassword")).toBe("bot-password-123");
          expect(bodyParams?.get("lgtoken")).toBe("tok-login-xyz+\\");
          loggedInSession = true;
          return new Response(
            JSON.stringify({
              login: { result: "Success", lguserid: 777, lgusername: "Viosca" }
            }),
            {
              status: 200,
              headers: {
                "set-cookie": "enwikiUserID=777; Path=/, enwikiUserName=Viosca; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Path=/"
              }
            }
          );
        }

        if (u.searchParams.get("meta") === "userinfo") {
          if (!loggedInSession || !headers.get("cookie")?.includes("enwikiUserID=777")) {
            return new Response(
              JSON.stringify({ query: { userinfo: { id: 0, name: "127.0.0.1", anon: true } } }),
              { status: 200 }
            );
          }
          return new Response(
            JSON.stringify({
              query: {
                userinfo: {
                  id: 777,
                  name: "Viosca",
                  editcount: 15,
                  groups: ["*", "user"],
                  rights: ["read", "edit"]
                }
              }
            }),
            { status: 200 }
          );
        }

        return new Response(JSON.stringify({}), { status: 200 });
      }
    });

    const driver = new MediaWikiDriver({ client });
    const home = await driver.resolveHomeDirectory();
    expect(home).toEqual({ username: "Viosca", homePath: "/home/Viosca" });
    expect(jar.getCookieHeader("https://en.wikipedia.org/w/api.php")).toContain("enwikiUserID=777");
    expect(jar.getCookieHeader("https://en.wikipedia.org/w/api.php")).toContain("enwikiUserName=Viosca");

    // Cookies do NOT leak to cross-origin Wikidata
    await client.getWikibaseEntity("Q7251");
    expect(requestCookies.filter((r) => r.host === "www.wikidata.org").every((r) => r.cookie === null)).toBe(true);

    // Failed BotPassword login throws MediaWikiApiError("LOGIN_FAILED")
    const badClient = new MediaWikiClient({
      site: "wikipedia",
      username: "Viosca@Bot",
      password: "wrong",
      disableRateLimiting: true,
      fetchImpl: async (input) => {
        const u = new URL(String(input));
        if (u.searchParams.get("meta") === "tokens") {
          return new Response(JSON.stringify({ query: { tokens: { logintoken: "t1" } } }), { status: 200 });
        }
        return new Response(
          JSON.stringify({ login: { result: "Failed", reason: "Incorrect username or password" } }),
          { status: 200 }
        );
      }
    });
    await expect(badClient.getCurrentUser()).rejects.toMatchObject({
      name: "MediaWikiApiError",
      code: "LOGIN_FAILED"
    });
  });

  it("uses credentials: 'include' on same-origin browser requests and 'omit' + origin=* on cross-origin Wikibase requests", async () => {
    const seenCredentials: Array<{ host: string; url: string; credentials?: RequestCredentials }> = [];
    let browserAnon = false;

    const client = new MediaWikiClient({
      site: "wikipedia",
      isBrowser: true,
      browserOrigin: "https://en.wikipedia.org",
      disableRateLimiting: true,
      fetchImpl: async (input, init) => {
        const url = String(input);
        const u = new URL(url);
        seenCredentials.push({ host: u.hostname, url, credentials: init?.credentials });

        if (u.hostname === "www.wikidata.org") {
          return new Response(
            JSON.stringify({
              entities: {
                Q7251: { id: "Q7251", type: "item", labels: { en: { language: "en", value: "Alan Turing" } }, claims: {}, sitelinks: {} }
              }
            }),
            { status: 200 }
          );
        }

        if (u.searchParams.get("meta") === "userinfo") {
          return new Response(
            JSON.stringify({
              query: {
                userinfo: browserAnon
                  ? { id: 0, name: "127.0.0.1", anon: true }
                  : { id: 99, name: "BrowserUser", groups: ["*", "user"], rights: ["read", "edit"] }
              }
            }),
            { status: 200 }
          );
        }

        return new Response(JSON.stringify({}), { status: 200 });
      }
    });

    const driver = new MediaWikiDriver({ client });
    expect(await driver.resolveHomeDirectory()).toEqual({
      username: "BrowserUser",
      homePath: "/home/BrowserUser"
    });
    await client.getWikibaseEntity("Q7251");

    const sameOriginReq = seenCredentials.find((r) => r.host === "en.wikipedia.org");
    const crossOriginReq = seenCredentials.find((r) => r.host === "www.wikidata.org");
    expect(sameOriginReq?.credentials).toBe("include");
    expect(sameOriginReq?.url).not.toContain("origin=");
    expect(crossOriginReq?.credentials).toBe("omit");
    expect(crossOriginReq?.url).toContain("origin=*");

    // Anonymous browser session returns null from resolveHomeDirectory()
    browserAnon = true;
    client.invalidateCurrentUser();
    expect(await driver.resolveHomeDirectory()).toBeNull();
  });
});

describe("@schemanix/driver-mediawiki (Milestone 4.2 — Safe Mutations, Sandbox, Move & Watchlist)", () => {
  it("enforces Rule 7 guard, edits ~/sandbox & subpages, refreshes badtoken, detects baserevid EEXIST, moves, and manages ~/watchlist", async () => {
    const pages: Record<
      string,
      {
        pageid: number;
        ns: number;
        title: string;
        revid: number;
        content: string;
        sections?: Array<{ index: number; line: string; wikitext: string }>;
        protection?: Array<{ type: string; level: string }>;
      }
    > = {
      "Alan Turing": {
        pageid: 1208,
        ns: 0,
        title: "Alan Turing",
        revid: 100,
        content: "'''Alan Turing'''\n== Early life ==\nBorn in London.",
        sections: [{ index: 1, line: "Early life", wikitext: "== Early life ==\nBorn in London." }]
      },
      Earth: {
        pageid: 9228,
        ns: 0,
        title: "Earth",
        revid: 200,
        content: "'''Earth'''",
        protection: [{ type: "edit", level: "sysop" }]
      },
      "User:OtherUser": {
        pageid: 555,
        ns: 2,
        title: "User:OtherUser",
        revid: 50,
        content: "Other user page."
      }
    };

    const watchlist = new Set<string>(["Earth"]);
    let csrfCounter = 1;
    let simulateBadTokenOnce = false;
    let simulateConflictOnce = false;
    const editCalls: Array<{ title: string; text: string; summary?: string; section?: string; baserevid?: string; maxlag?: string; token?: string }> = [];
    const moveCalls: Array<{ from: string; to: string; reason?: string }> = [];
    const watchCalls: Array<{ title: string; unwatch: boolean }> = [];
    let nextPageId = 3000;

    const client = new MediaWikiClient({
      site: "wikipedia",
      oauthToken: "oauth-write-tok",
      disableRateLimiting: true,
      fetchImpl: async (input, init) => {
        const u = new URL(String(input));
        const body = typeof init?.body === "string" ? new URLSearchParams(init.body) : null;
        const action = body?.get("action") ?? u.searchParams.get("action");
        const meta = u.searchParams.get("meta");
        const list = u.searchParams.get("list");
        const prop = u.searchParams.get("prop");

        if (meta === "siteinfo") {
          return new Response(
            JSON.stringify({
              query: {
                general: { sitename: "Wikipedia", dbname: "enwiki", lang: "en", articlepath: "/wiki/$1" },
                namespaces: {
                  "0": { id: 0, name: "", content: true, subpages: false },
                  "2": { id: 2, name: "User", canonical: "User", content: false, subpages: true },
                  "3": { id: 3, name: "User talk", canonical: "User talk", content: false, subpages: true }
                }
              }
            }),
            { status: 200 }
          );
        }

        if (meta === "userinfo") {
          return new Response(
            JSON.stringify({
              query: {
                userinfo: {
                  id: 42,
                  name: "Viosca",
                  editcount: 10,
                  groups: ["*", "user", "autoconfirmed"],
                  rights: ["read", "edit", "move"]
                }
              }
            }),
            { status: 200 }
          );
        }

        if (meta === "tokens") {
          const type = u.searchParams.get("type");
          const tok = `${type}-tok-${csrfCounter++}+\\`;
          return new Response(
            JSON.stringify({
              query: {
                tokens: type === "watch" ? { watchtoken: tok } : { csrftoken: tok }
              }
            }),
            { status: 200 }
          );
        }

        if (list === "users|usercontribs") {
          const target = u.searchParams.get("ususers") ?? "";
          return new Response(
            JSON.stringify({
              query: {
                users: [{ userid: target === "Viosca" ? 42 : 55, name: target, editcount: 10, groups: ["*", "user"] }],
                usercontribs: []
              }
            }),
            { status: 200 }
          );
        }

        if (list === "allpages") {
          const pfx = u.searchParams.get("apprefix") ?? "";
          const matches = Object.values(pages)
            .filter((p) => p.ns === 2 && p.title.startsWith(`User:${pfx}`))
            .map((p) => ({ pageid: p.pageid, ns: p.ns, title: p.title }));
          return new Response(JSON.stringify({ query: { allpages: matches } }), { status: 200 });
        }

        if (list === "watchlistraw") {
          return new Response(
            JSON.stringify({
              query: {
                watchlistraw: Array.from(watchlist).map((title) => ({
                  ns: pages[title]?.ns ?? 0,
                  title,
                  changed: "2026-11-28T00:00:00Z"
                }))
              }
            }),
            { status: 200 }
          );
        }

        if (action === "query" && u.searchParams.has("titles")) {
          const title = u.searchParams.get("titles")!;
          const rec = pages[title];
          if (!rec) {
            return new Response(JSON.stringify({ query: { pages: [{ ns: 0, title, missing: true }] } }), { status: 200 });
          }
          if (prop === "revisions") {
            return new Response(
              JSON.stringify({
                query: {
                  pages: [
                    {
                      pageid: rec.pageid,
                      ns: rec.ns,
                      title: rec.title,
                      revisions: [{ revid: rec.revid, user: "Viosca", timestamp: "2026-11-28T00:00:00Z", content: rec.content }]
                    }
                  ]
                }
              }),
              { status: 200 }
            );
          }
          return new Response(
            JSON.stringify({
              query: {
                pages: [
                  {
                    pageid: rec.pageid,
                    ns: rec.ns,
                    title: rec.title,
                    lastrevid: rec.revid,
                    length: rec.content.length,
                    touched: "2026-11-28T00:00:00Z",
                    protection: rec.protection ?? []
                  }
                ]
              }
            }),
            { status: 200 }
          );
        }

        if (action === "parse") {
          const title = u.searchParams.get("page")!;
          const rec = pages[title];
          if (!rec) return new Response(JSON.stringify({ error: { code: "missingtitle", info: "Missing" } }), { status: 200 });
          if (prop === "wikitext") {
            const sec = Number(u.searchParams.get("section"));
            return new Response(
              JSON.stringify({
                parse: { wikitext: rec.sections?.find((s) => s.index === sec)?.wikitext ?? rec.content }
              }),
              { status: 200 }
            );
          }
          return new Response(
            JSON.stringify({
              parse: {
                pageid: rec.pageid,
                title: rec.title,
                sections: (rec.sections ?? []).map((s) => ({
                  index: String(s.index),
                  line: s.line,
                  anchor: s.line.replace(/ /g, "_"),
                  number: String(s.index),
                  level: "2"
                })),
                links: [],
                templates: []
              }
            }),
            { status: 200 }
          );
        }

        if (action === "edit" && init?.method === "POST") {
          if (simulateBadTokenOnce) {
            simulateBadTokenOnce = false;
            return new Response(JSON.stringify({ error: { code: "badtoken", info: "Invalid CSRF token" } }), { status: 200 });
          }
          if (simulateConflictOnce) {
            simulateConflictOnce = false;
            return new Response(JSON.stringify({ error: { code: "editconflict", info: "Edit conflict detected" } }), { status: 200 });
          }
          const title = body?.get("title") ?? "";
          const text = body?.get("text") ?? "";
          const summary = body?.get("summary") ?? undefined;
          const section = body?.get("section") ?? undefined;
          const baserevid = body?.get("baserevid") ?? undefined;
          const maxlag = body?.get("maxlag") ?? undefined;
          const token = body?.get("token") ?? undefined;
          editCalls.push({ title, text, summary, section, baserevid, maxlag, token });

          const existing = pages[title];
          if (existing) {
            existing.revid += 1;
            if (section) {
              const secNum = Number(section);
              const secObj = existing.sections?.find((s) => s.index === secNum);
              if (secObj) secObj.wikitext = text;
            } else {
              existing.content = text;
            }
            return new Response(
              JSON.stringify({ edit: { result: "Success", pageid: existing.pageid, title, newrevid: existing.revid } }),
              { status: 200 }
            );
          }
          const created = {
            pageid: nextPageId++,
            ns: title.startsWith("User:") ? 2 : 0,
            title,
            revid: 1,
            content: text
          };
          pages[title] = created;
          return new Response(
            JSON.stringify({ edit: { result: "Success", pageid: created.pageid, title, newrevid: 1 } }),
            { status: 200 }
          );
        }

        if (action === "move" && init?.method === "POST") {
          const from = body?.get("from") ?? "";
          const to = body?.get("to") ?? "";
          const reason = body?.get("reason") ?? undefined;
          moveCalls.push({ from, to, reason });
          const rec = pages[from];
          if (!rec) return new Response(JSON.stringify({ error: { code: "missingtitle", info: "Missing" } }), { status: 200 });
          delete pages[from];
          rec.title = to;
          pages[to] = rec;
          return new Response(JSON.stringify({ move: { from, to, reason } }), { status: 200 });
        }

        if (action === "watch" && init?.method === "POST") {
          const title = body?.get("titles") ?? "";
          const unwatch = body?.get("unwatch") === "1";
          watchCalls.push({ title, unwatch });
          if (unwatch) {
            watchlist.delete(title);
          } else {
            watchlist.add(title);
          }
          return new Response(
            JSON.stringify({ watch: [{ title, watched: !unwatch, unwatched: unwatch }] }),
            { status: 200 }
          );
        }

        return new Response(JSON.stringify({}), { status: 200 });
      }
    });

    const driver = new MediaWikiDriver({ client });
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", driver);
    const session = new ShellSession({ vfs, color: false });
    const home = await vfs.resolveHomeDirectory();
    session.setHomeUser(home!.username);

    // 1. Rule 7 Public Namespace Guard locks public & other users' writes by default
    await expect(vfs.writeFile("/pages/Alan Turing/source", "vandalism")).rejects.toMatchObject({
      code: "EROFS",
      message: expect.stringContaining("--allow-public-edit")
    });
    await expect(vfs.writeFile("/home/OtherUser/source", "nope")).rejects.toMatchObject({
      code: "EROFS"
    });
    await expect(vfs.rename("/home/Viosca/sandbox", "/pages/Draft")).rejects.toMatchObject({
      code: "EROFS"
    });

    // 2. Personal ~/sandbox & ~/subpages (ls, touch, mkdir, writeFile, $SNX_EDIT_SUMMARY)
    expect((await session.execute("ls -1 ~")).stdout).toContain("sandbox");
    expect((await session.execute("ls -1 ~")).stdout).toContain("watchlist");
    expect((await session.execute("cat ~/sandbox/source")).stdout).toBe("");

    await session.execute('export SNX_EDIT_SUMMARY="Initial sandbox draft"');
    const writeRes = await session.execute('echo "Hello wiki sandbox" > ~/sandbox/source');
    expect(writeRes.exitCode).toBe(0);
    expect(editCalls[0]).toMatchObject({
      title: "User:Viosca/sandbox",
      text: "Hello wiki sandbox\n",
      summary: "Initial sandbox draft",
      maxlag: "5"
    });
    expect((await session.execute("cat ~/sandbox/source")).stdout).toBe("Hello wiki sandbox\n");

    expect((await session.execute("touch ~/subpages/notes")).exitCode).toBe(0);
    expect((await session.execute("mkdir ~/subpages/ideas")).exitCode).toBe(0);
    expect((await session.execute('echo "Idea 1" > ~/subpages/ideas/source')).exitCode).toBe(0);
    expect((await session.execute("cat ~/subpages/ideas/source")).stdout).toBe("Idea 1\n");

    // 3. Automatic CSRF badtoken refresh & baserevid editconflict -> EEXIST
    simulateBadTokenOnce = true;
    await vfs.writeFile("/home/Viosca/sandbox/source", "Updated after badtoken\n");
    expect(editCalls[editCalls.length - 1].token).toContain("csrf-tok-2");

    simulateConflictOnce = true;
    await expect(vfs.writeFile("/home/Viosca/sandbox/source", "Stale edit")).rejects.toMatchObject({
      code: "EEXIST"
    });

    // 4. Unlocked public editing (SNX_MW_ALLOW_PUBLIC_EDIT=1), section editing & sysop protection check
    await session.execute("export SNX_MW_ALLOW_PUBLIC_EDIT=1");
    const secEdit = await session.execute(
      'echo "== Early life ==\nUpdated bio." > "/pages/Alan Turing/sections/01 Early life"'
    );
    expect(secEdit.exitCode).toBe(0);
    expect(editCalls[editCalls.length - 1]).toMatchObject({
      title: "Alan Turing",
      section: "1",
      baserevid: "100"
    });
    await expect(vfs.writeFile("/pages/Earth/source", "Protected")).rejects.toMatchObject({
      code: "EROFS",
      message: expect.stringContaining("sysop-protected")
    });

    // 5. Atomic move (action=move) & ~/watchlist (ln -s / rm -f)
    const mvRes = await session.execute("mv ~/subpages/notes ~/subpages/archived_notes");
    expect(mvRes.exitCode).toBe(0);
    expect(moveCalls).toEqual([
      {
        from: "User:Viosca/notes",
        to: "User:Viosca/archived_notes",
        reason: "Initial sandbox draft"
      }
    ]);

    const lnRes = await session.execute("ln -s '/pages/Alan Turing' ~/watchlist/");
    expect(lnRes.exitCode).toBe(0);
    expect(watchCalls).toContainEqual({ title: "Alan Turing", unwatch: false });
    expect((await session.execute("ls -1N ~/watchlist")).stdout).toContain("Alan Turing");

    const rmRes = await session.execute("rm -f '~/watchlist/Alan Turing'");
    expect(rmRes.exitCode).toBe(0);
    expect(watchCalls).toContainEqual({ title: "Alan Turing", unwatch: true });
    expect((await session.execute("ls -1N ~/watchlist")).stdout).not.toContain("Alan Turing");
  });

  it("supports /users alias, mkdir pinning on /pages, /categories, /users, /home, #REDIRECT seeding, and watchlist ns=0 seeding", async () => {
    const pages: Record<string, { pageid: number; ns: number; title: string; redirect?: boolean; missing?: boolean }> = {
      "Quantum mechanics": { pageid: 10, ns: 0, title: "Quantum mechanics" },
      USA: { pageid: 11, ns: 0, title: "USA", redirect: true },
      "United States": { pageid: 12, ns: 0, title: "United States" },
      "Alan Turing": { pageid: 13, ns: 0, title: "Alan Turing" },
      "Category:Mathematics": { pageid: 14, ns: 14, title: "Category:Mathematics" }
    };
    const redirectTargets: Record<string, string> = { USA: "United States" };

    const makeFetch = (authenticated: boolean) => async (input: string | URL | Request) => {
      const u = new URL(String(input));
      const action = u.searchParams.get("action");
      const meta = u.searchParams.get("meta");
      const list = u.searchParams.get("list");

      if (meta === "siteinfo") {
        return new Response(
          JSON.stringify({
            query: {
              general: { sitename: "Wikipedia", dbname: "enwiki", lang: "en" },
              namespaces: {
                "0": { id: 0, name: "" },
                "2": { id: 2, name: "User" },
                "3": { id: 3, name: "User talk" },
                "14": { id: 14, name: "Category" }
              }
            }
          }),
          { status: 200 }
        );
      }
      if (meta === "userinfo") {
        return new Response(
          JSON.stringify({
            query: {
              userinfo: authenticated ? { id: 1, name: "Viosca" } : { id: 0, name: "127.0.0.1", anon: true }
            }
          }),
          { status: 200 }
        );
      }
      if (list === "watchlistraw") {
        return new Response(
          JSON.stringify({
            query: {
              watchlistraw: [
                { ns: 0, title: "Black hole", changed: "2026-12-01T00:00:00Z" },
                { ns: 1, title: "Talk:Black hole", changed: "2026-12-01T00:00:00Z" }
              ]
            }
          }),
          { status: 200 }
        );
      }
      if (list === "categorymembers") {
        const cmtitle = u.searchParams.get("cmtitle") ?? "";
        return new Response(
          JSON.stringify({
            query: {
              categorymembers:
                cmtitle === "Category:Mathematics" ? [{ pageid: 13, ns: 0, title: "Alan Turing", type: "page" }] : []
            }
          }),
          { status: 200 }
        );
      }
      if (list === "users" || list === "users|usercontribs") {
        const ususers = u.searchParams.get("ususers") ?? "";
        const users =
          ususers === "Viosca" || ususers === "Ada"
            ? [{ userid: 1, name: ususers, editcount: 5 }]
            : [{ name: ususers, missing: true }];
        return new Response(JSON.stringify({ query: { users, usercontribs: [] } }), { status: 200 });
      }
      if (list === "usercontribs") {
        return new Response(JSON.stringify({ query: { usercontribs: [] } }), { status: 200 });
      }
      if (action === "query") {
        const titlesParam = u.searchParams.get("titles") ?? "";
        const title = titlesParam.split("|")[0];
        if (u.searchParams.get("redirects") === "1" && redirectTargets[title]) {
          return new Response(
            JSON.stringify({
              query: {
                redirects: [{ from: title, to: redirectTargets[title] }],
                pages: [{ pageid: 12, ns: 0, title: redirectTargets[title] }]
              }
            }),
            { status: 200 }
          );
        }
        const rec = pages[title];
        return new Response(
          JSON.stringify({
            query: {
              pages: [rec ? rec : { ns: 0, title, missing: true }]
            }
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ query: {} }), { status: 200 });
    };

    const anonClient = new MediaWikiClient({
      site: "wikipedia",
      disableRateLimiting: true,
      fetchImpl: makeFetch(false)
    });
    const anonDriver = new MediaWikiDriver({
      client: anonClient,
      extraPages: ["Quantum mechanics", "USA", "Missing Page"],
      extraCategories: ["Physics"],
      extraUsers: ["Ada"]
    });
    const vfs = new SchemanixVFS({ disableRateLimiting: true });
    vfs.mount("/", anonDriver);

    const rootNames = (await vfs.readdir("/")).map((e) => e.name);
    expect(rootNames).toContain("users");
    expect(rootNames).toContain("home");

    const pageEntries = await vfs.readdir("/pages");
    expect(pageEntries.map((e) => e.name)).toContain("Quantum mechanics");
    expect(pageEntries.map((e) => e.name)).toContain("USA");
    expect(pageEntries.map((e) => e.name)).toContain("United States");
    expect(pageEntries.map((e) => e.name)).not.toContain("Missing Page");
    expect(pageEntries.find((e) => e.name === "USA")?.type).toBe("symlink");

    await vfs.mkdir("/pages/Alan_Turing");
    expect((await vfs.readdir("/pages")).map((e) => e.name)).toContain("Alan Turing");
    await expect(vfs.mkdir("/pages/Alan_Turing")).rejects.toMatchObject({ code: "EEXIST" });
    await expect(vfs.mkdir("/pages/active")).rejects.toMatchObject({ code: "EEXIST" });
    await expect(vfs.mkdir("/pages/NoSuchPage")).rejects.toMatchObject({ code: "ENOENT" });

    await vfs.mkdir("/categories/Mathematics");
    expect((await vfs.readdir("/categories")).map((e) => e.name)).toEqual(["Mathematics", "Physics"]);
    await expect(vfs.mkdir("/categories/NoSuchCat")).rejects.toMatchObject({ code: "ENOENT" });

    await vfs.mkdir("/users/Viosca");
    expect((await vfs.readdir("/users")).map((e) => e.name)).toEqual(["Ada", "Viosca"]);
    expect((await vfs.readdir("/home")).map((e) => e.name)).toEqual(["Ada", "Viosca"]);
    await expect(vfs.mkdir("/home/NoSuchUser")).rejects.toMatchObject({ code: "ENOENT" });

    // Authenticated mount auto-seeds ns=0 watchlist pages on /pages readdir
    const authClient = new MediaWikiClient({
      site: "wikipedia",
      oauthToken: "test-token",
      disableRateLimiting: true,
      fetchImpl: makeFetch(true)
    });
    const authDriver = new MediaWikiDriver({ client: authClient });
    const vfsAuth = new SchemanixVFS({ disableRateLimiting: true });
    vfsAuth.mount("/", authDriver);

    const authPages = (await vfsAuth.readdir("/pages")).map((e) => e.name);
    expect(authPages).toContain("Black hole");
    expect(authPages).not.toContain("Talk:Black hole");
  });
});
