// নিজের ডোমেইনে বিজ্ঞাপন-বন্ধ DNS (DoH) — Cloudflare Worker, ফ্রি
// কোনো টোকেন, API key বা ব্যক্তিগত তথ্য এই কোডে নেই।
//
// এটা কী করে:
//   https://dns.tomardomain.com/dns-query  -> এই লিংক ব্রাউজার/অ্যাপে বসালে
//   বিজ্ঞাপনের ডোমেইন বন্ধ হবে। ভেতরে ফিল্টারিং করে AdGuard-এর ফ্রি DNS,
//   আর নিচের MY_BLOCK_LIST-এ তুমি নিজে যেসব ডোমেইন লিখবে সেগুলোও বন্ধ হবে।
//
// এটা কী করে না:
//   ফোনের Private DNS (DoT)-এ এই নাম বসানো যাবে না। ওটার জন্য VPS লাগবে।
//   ফোনের Private DNS-এ সরাসরি dns.adguard-dns.com বসানো যায়, ফ্রি।
//
// বসানোর ধাপ (ফোন দিয়েই হবে):
//   ১. Cloudflare-এ Workers & Pages > Create > এই পুরো কোডটা বসিয়ে Deploy করো
//   ২. ওই Worker-এর Settings > Domains & Routes > Add custom domain:
//      dns.tomardomain.com (তোমার আসল ডোমেইন দিয়ে)
//   ৩. ব্রাউজারে https://dns.tomardomain.com খুললে "চলছে" লেখা দেখবে
//   ৪. Chrome-এ: Settings > Privacy and security > Use secure DNS >
//      Customised: https://dns.tomardomain.com/dns-query

// নিজে বন্ধ করতে চাইলে এখানে ডোমেইন যোগ করো, যেমন "example-ads.com"
const MY_BLOCK_LIST = [
  // "ads.example.com",
];

const UPSTREAM = "https://dns.adguard-dns.com/dns-query";

function isBlocked(name) {
  const n = name.toLowerCase().replace(/\.$/, "");
  return MY_BLOCK_LIST.some((d) => {
    const b = d.toLowerCase().replace(/\.$/, "");
    return n === b || n.endsWith("." + b);
  });
}

// DNS প্রশ্ন থেকে ডোমেইনের নাম বের করা (wire format)
function readQName(bytes) {
  let i = 12;
  const labels = [];
  while (i < bytes.length) {
    const len = bytes[i];
    if (len === 0) break;
    if (len > 63 || i + 1 + len > bytes.length) return null;
    labels.push(new TextDecoder().decode(bytes.slice(i + 1, i + 1 + len)));
    i += 1 + len;
  }
  return labels.length ? labels.join(".") : null;
}

// বন্ধ ডোমেইনের জন্য NXDOMAIN উত্তর বানানো
function nxdomain(query) {
  const out = new Uint8Array(query);
  out[2] = 0x81;
  out[3] = 0x83; // response, NXDOMAIN
  out[6] = 0; out[7] = 0;   // answer count = 0
  out[8] = 0; out[9] = 0;   // authority count = 0
  out[10] = 0; out[11] = 0; // additional count = 0
  return out;
}

function base64UrlToBytes(s) {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

const HOME = `<!doctype html>
<html lang="bn"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>আমার বিজ্ঞাপন-বন্ধ DNS</title>
<body style="font-family:sans-serif;max-width:560px;margin:40px auto;padding:0 16px;line-height:1.7">
<h2>✅ DNS চলছে</h2>
<p>ব্রাউজার বা অ্যাপে এই লিংকটা বসাও:</p>
<p><code id="u"></code></p>
<p>Chrome-এ: Settings &gt; Privacy and security &gt; Use secure DNS &gt; Customised, তারপর ওই লিংকটা বসাও।</p>
<p>ফোনের Private DNS-এ এই নাম চলবে না, ওখানে <code>dns.adguard-dns.com</code> বসাও।</p>
<script>document.getElementById('u').textContent = location.origin + '/dns-query';</script>
</body></html>`;

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/" || url.pathname === "/health") {
      return new Response(HOME, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }

    if (url.pathname !== "/dns-query") {
      return new Response("Not found", { status: 404 });
    }

    // প্রশ্নটা বের করা: POST body, GET ?dns=, অথবা JSON ?name=
    let query = null;
    let jsonName = null;
    if (request.method === "POST") {
      query = new Uint8Array(await request.arrayBuffer());
    } else if (url.searchParams.get("dns")) {
      try {
        query = base64UrlToBytes(url.searchParams.get("dns"));
      } catch {
        return new Response("Bad dns parameter", { status: 400 });
      }
    } else if (url.searchParams.get("name")) {
      jsonName = url.searchParams.get("name");
    } else {
      return new Response("DNS query missing", { status: 400 });
    }

    const name = jsonName || (query ? readQName(query) : null);

    // নিজের ব্লক লিস্টে থাকলে এখানেই বন্ধ
    if (name && isBlocked(name)) {
      if (jsonName) {
        return Response.json({ Status: 3, Question: [{ name, type: 1 }], Answer: [] });
      }
      return new Response(nxdomain(query), {
        headers: { "content-type": "application/dns-message" },
      });
    }

    // বাকিটা AdGuard-এর ফ্রি ফিল্টারিং DNS-এ পাঠানো
    const upstreamUrl = jsonName
      ? "https://dns.adguard-dns.com/resolve?" + url.searchParams.toString()
      : UPSTREAM + (request.method === "GET" ? "?dns=" + url.searchParams.get("dns") : "");

    const upstream = await fetch(upstreamUrl, {
      method: request.method,
      headers: {
        "content-type": jsonName ? "application/dns-json" : "application/dns-message",
        accept: jsonName ? "application/dns-json" : "application/dns-message",
      },
      body: request.method === "POST" ? query : undefined,
    });

    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        "content-type":
          upstream.headers.get("content-type") ||
          (jsonName ? "application/dns-json" : "application/dns-message"),
        "access-control-allow-origin": "*",
      },
    });
  },
};
