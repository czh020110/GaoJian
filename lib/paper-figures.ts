type Graphic = { kind: "svg"; source: string } | { kind: "image" };
const resources = new Map<string, Promise<Graphic>>();
const resourceSizes = new Map<string, number>();
function forget(url: string) { resources.delete(url); resourceSizes.delete(url); }
let placement = 0;

async function graphic(url: string): Promise<Graphic> {
  const found = resources.get(url);
  if (found) { resources.delete(url); resources.set(url, found); return found; }
  const job = (async (): Promise<Graphic> => {
    const response = await fetch(url, { credentials: "same-origin", cache: "no-store" });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || "无法加载图示");
    }
    const type = response.headers.get("content-type") || "";
    if (type.includes("image/svg+xml")) return { kind: "svg", source: await response.text() };
    if (/^image\/(png|jpeg|gif|webp|avif)/.test(type)) {
      await response.body?.cancel();
      return { kind: "image" };
    }
    throw new Error("此图示格式暂不支持正文显示");
  })();
  resources.set(url, job);
  if (resources.size > 24) forget(resources.keys().next().value!);
  try {
    const result = await job;
    if (resources.get(url) === job) resourceSizes.set(url, result.kind === "svg" ? result.source.length : 0);
    while (resources.size && [...resourceSizes.values()].reduce((total, size) => total + size, 0) > 64 * 1024 * 1024) forget(resources.keys().next().value!);
    return result;
  } catch (error) { forget(url); throw error; }
}

// Only drawing primitives emitted by the PDF renderer enter the document.
// Each placement has its own IDs, so English/Chinese pages cannot share a
// clip path, font glyph or bitmap accidentally.
export function paperSvg(source: string, doc: Document): SVGSVGElement {
  const parsed = new DOMParser().parseFromString(source, "image/svg+xml");
  const svg = parsed.documentElement;
  if (svg.localName !== "svg" || svg.namespaceURI !== "http://www.w3.org/2000/svg" || parsed.querySelector("parsererror")) throw new Error("PDF 页面格式无效");
  const viewBox = (svg.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
  if (viewBox.length !== 4 || !viewBox.every(Number.isFinite) || viewBox[2] <= 0 || viewBox[3] <= 0) throw new Error("PDF 页面尺寸无效");
  const tags = new Set("svg g defs symbol path use clippath mask image pattern lineargradient radialgradient stop rect circle ellipse line polygon polyline text tspan filter fecolormatrix feblend fecomposite fegaussianblur feoffset femerge femergenode".split(" "));
  const attrs = new Set("id xmlns xmlns:xlink width height viewbox preserveaspectratio x y x1 x2 y1 y2 cx cy r rx ry d points transform fill fill-rule fill-opacity stroke stroke-width stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset stroke-opacity opacity clip-path clip-rule clippathunits mask maskunits maskcontentunits patternunits patterncontentunits patterntransform gradientunits gradienttransform offset stop-color stop-opacity color-interpolation-filters overflow filter filterunits primitiveunits values type in in2 result mode operator k1 k2 k3 k4 stddeviation dx dy href xlink:href style font-family font-size font-weight font-style text-anchor".split(" "));
  const styles = new Set("fill fill-rule fill-opacity stroke stroke-width stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset stroke-opacity opacity clip-path clip-rule mask filter color-interpolation-filters stop-color stop-opacity font-family font-size font-weight font-style text-anchor overflow".split(" "));
  const prefix = "pdf-" + (++placement) + "-";
  const nodes = [svg, ...svg.querySelectorAll("*")];
  const ids = new Map(nodes.filter(node => node.hasAttribute("id")).map(node => [node.getAttribute("id")!, prefix + node.getAttribute("id")]));
  for (const node of nodes) {
    if (node.namespaceURI !== "http://www.w3.org/2000/svg" || !tags.has(node.localName.toLowerCase())) { node.remove(); continue; }
    for (const attribute of [...node.attributes]) {
      const name = attribute.name.toLowerCase();
      let value = attribute.value;
      if (!attrs.has(name) || /[<>]|(?:javascript|expression|@import)/i.test(value)) { node.removeAttributeNode(attribute); continue; }
      if (name === "id") value = ids.get(value)!;
      else if (name === "href" || name === "xlink:href") {
        if (value.startsWith("#") && ids.has(value.slice(1))) value = "#" + ids.get(value.slice(1));
        else if (!(node.localName === "image" && /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/.test(value))) { node.removeAttributeNode(attribute); continue; }
      } else {
        if (name === "style") value = value.split(";").filter(declaration => styles.has(declaration.split(":")[0].trim().toLowerCase())).join(";");
        // Local paint-server references are the only URLs allowed in SVG/CSS.
        value = value.replace(/url\(\s*['"]?#([^)'"\s]+)['"]?\s*\)/g, (_, id: string) => "url(#" + (ids.get(id) || prefix + "missing") + ")");
        if (/url\(\s*(?!#)/i.test(value) || /(?:https?:|\/\/|data:|\\)/i.test(value)) { node.removeAttributeNode(attribute); continue; }
      }
      attribute.value = value;
    }
  }
  svg.removeAttribute("width"); svg.removeAttribute("height");
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
  return doc.importNode(svg, true) as unknown as SVGSVGElement;
}

export function mountPaperFigures(root: HTMLElement) {
  let disposed = false;
  const load = async (element: HTMLElement) => {
    const src = element.dataset.figureSrc!;
    const url = src + (src.includes("?") ? "&" : "?") + "render=vector&page=" + (element.dataset.figurePage || "1");
    try {
      const result = await graphic(url);
      if (disposed || !root.contains(element)) return;
      if (result.kind === "svg") element.replaceChildren(paperSvg(result.source, root.ownerDocument));
      else {
        const image = root.ownerDocument.createElement("img");
        image.src = src; image.alt = element.getAttribute("aria-label") || "图示"; image.dataset.image = src;
        element.replaceChildren(image);
      }
      element.classList.remove("loading", "failed");
      element.setAttribute("aria-busy", "false");
    } catch (error) {
      if (disposed || !root.contains(element)) return;
      element.classList.remove("loading"); element.classList.add("failed");
      element.setAttribute("aria-busy", "false");
      const message = root.ownerDocument.createElement("span");
      message.textContent = (error as Error).message;
      const retry = root.ownerDocument.createElement("button");
      retry.type = "button"; retry.textContent = "重试";
      retry.onclick = () => { element.classList.add("loading"); void load(element); };
      element.replaceChildren(message, retry);
    }
  };
  const figures = root.querySelectorAll<HTMLElement>("[data-figure-src]");
  const observer = typeof IntersectionObserver === "undefined" ? undefined : new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) { observer!.unobserve(entry.target); void load(entry.target as HTMLElement); }
  }, { rootMargin: "1000px" });
  figures.forEach(element => observer ? observer.observe(element) : void load(element));
  return () => { disposed = true; observer?.disconnect(); };
}
