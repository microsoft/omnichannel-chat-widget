import "@testing-library/jest-dom";

import * as React from "react";

import { cleanup, render } from "@testing-library/react";

import { BroadcastService } from "../services/BroadcastService";
import { decodeComponentString } from "./decodeComponentString";
import { encodeComponentString } from "./encodeComponentString";

const element = (type: string, props: Record<string, unknown>, key: string | null = "1") =>
    JSON.stringify({ $$typeof: "$$Symbol:react.element", type, key, ref: null, props, _owner: null, _store: {} });

const renderDecoded = (encoded: string) => render(<div data-testid="host">{decodeComponentString(encoded)}</div>);

describe("decodeComponentString", () => {
    afterEach(() => {
        cleanup();
        jest.restoreAllMocks();
    });

    it("decodes the documented footer override string with its style and text", () => {
        const footer = "{\"$$typeof\":\"$$Symbol:react.element\",\"type\":\"div\",\"key\":\"1\",\"ref\":null,\"props\":{\"style\":{\"fontSize\":\"11px\",\"fontFamily\":\"Segoe UI\",\"margin\":\"10px\",\"padding\":\"2px\"},\"children\":\"© Microsoft 2022\"},\"_owner\":null,\"_store\":{}}";
        const { getByText } = renderDecoded(footer);

        const node = getByText("© Microsoft 2022");
        expect(node.tagName).toBe("DIV");
        expect(node).toHaveStyle({ fontSize: "11px", margin: "10px" });
    });

    it("round-trips an encodeComponentString override with nested children, fragments and a data: image", () => {
        const icon = "data:image/png;base64,iVBORw0KGgo=";
        const encoded = encodeComponentString(
            <>
                <button role="button" aria-label="Upload" className="upload" style={{ color: "white" }}>
                    <img src={icon} alt="upload icon" />
                    <span>Upload</span>
                </button>
                <a href="https://contoso.com/help" target="_blank" rel="noreferrer">Help</a>
            </>
        );
        const { getByRole, getByAltText, getByText } = renderDecoded(encoded);

        const button = getByRole("button", { name: "Upload" });
        expect(button).toHaveClass("upload");
        expect(button).toHaveStyle({ color: "white" });
        expect(getByAltText("upload icon")).toHaveAttribute("src", icon);
        expect(getByText("Help")).toHaveAttribute("href", "https://contoso.com/help");
    });

    it("drops dangerouslySetInnerHTML so encoded strings cannot inject raw HTML", () => {
        const { getByTestId } = renderDecoded(element("div", { dangerouslySetInnerHTML: { __html: "<img src=x data-injected=\"1\">" } }));

        expect(getByTestId("host").querySelector("[data-injected]")).toBeNull();
        expect(getByTestId("host").firstElementChild?.innerHTML).toBe("");
    });

    it.each(["x-widget", "my-element", "X-Widget"])("drops the %s custom element, because its props become DOM properties", (tag) => {
        expect(decodeComponentString(element(tag, { title: "x" }))).toBeNull();
        const child = JSON.parse(element(tag, { children: "inner" }));
        const { getByTestId } = renderDecoded(element("div", { children: [child, "kept"] }));
        expect(getByTestId("host").querySelector(tag.toLowerCase())).toBeNull();
        expect(getByTestId("host").textContent).toBe("kept");
    });

    it.each(["svg", "SVG", "math", "Math"])("drops the %s namespace root, so no SVG or MathML element is created", (tag) => {
        expect(decodeComponentString(element(tag, { title: "x" }))).toBeNull();
        const link = JSON.parse(element("a", { href: "https://contoso.com", children: "inner" }));
        const root = JSON.parse(element(tag, { children: link }));
        const { getByTestId } = renderDecoded(element("div", { children: [root, "kept"] }));
        const host = getByTestId("host");
        expect(host.querySelector("svg, math")).toBeNull();
        expect(Array.from(host.querySelectorAll("*")).every((node) => node.namespaceURI === "http://www.w3.org/1999/xhtml")).toBe(true);
        expect(host.textContent).toBe("kept");
    });

    it("drops the is prop, so a built-in tag cannot upgrade to a custom element", () => {
        const { getByTestId } = renderDecoded(element("div", { is: "x-widget", IS: "x-widget", title: "kept" }));

        const node = getByTestId("host").firstElementChild as HTMLElement;
        expect(node.getAttribute("is")).toBeNull();
        expect(node).toHaveAttribute("title", "kept");
    });

    it("drops string event handler props, including lowercase attributes", () => {
        const { getByTestId } = renderDecoded(element("div", { onclick: "alert(1)", onClick: "alert(1)", title: "kept" }));

        const node = getByTestId("host").firstElementChild as HTMLElement;
        expect(node.tagName).toBe("DIV");
        expect(node.getAttribute("onclick")).toBeNull();
        expect(node).toHaveAttribute("title", "kept");
    });

    it.each(["outerHTML", "innerHTML", "innerText", "outerText", "textContent", "OuterHTML"])("drops the %s DOM property prop", (prop) => {
        const payload = "<img src=x onerror=alert(1)>";
        const decoded = decodeComponentString(element("div", { [prop]: payload, title: "kept" })) as React.ReactElement<Record<string, unknown>>;

        expect(decoded.props).not.toHaveProperty(prop);
        expect(decoded.props.title).toBe("kept");
    });

    it.each([
        "javascript:alert(1)",
        " JavaScript:alert(1)",
        "\t JaVaScRiPt:alert(1)",
        "java\tscript:alert(1)",
        "vbscript:msgbox(1)"
    ])("drops script URLs such as %p from link props", (href) => {
        const { getByText } = renderDecoded(element("a", { href, children: "link" }));

        expect(getByText("link")).not.toHaveAttribute("href");
    });

    it.each([
        ["formAction", "button"],
        ["xlinkHref", "a"],
        ["src", "img"]
    ])("drops a script URL from the %s prop", (prop, tag) => {
        const { getByTestId } = renderDecoded(element(tag, { [prop]: "javascript:alert(1)", title: "t" }));

        const node = getByTestId("host").firstElementChild as HTMLElement;
        expect(node).toHaveAttribute("title", "t");
        expect(node.getAttribute(prop.toLowerCase())).toBeNull();
        expect(node.getAttribute("xlink:href")).toBeNull();
    });

    it("drops a non-string URL prop that would stringify to a script URL", () => {
        const { getByText } = renderDecoded(element("a", { href: ["javascript:alert(1)"], children: "link" }));

        expect(getByText("link")).not.toHaveAttribute("href");
    });

    it("keeps plain text that mentions a script scheme in text props and children", () => {
        const text = "Learn javascript: basics";
        const { getByText } = renderDecoded(element("a", { href: "https://contoso.com/learn?topic=javascript:basics", title: text, "aria-label": text, children: text }));

        const link = getByText(text);
        expect(link).toHaveAttribute("title", text);
        expect(link).toHaveAttribute("aria-label", text);
        expect(link).toHaveAttribute("href", "https://contoso.com/learn?topic=javascript:basics");
    });

    it.each(["script", "iframe", "object", "embed", "SCRIPT", "style", "template", "noscript", "form", "FORM"])("does not render the blocked %s tag", (tag) => {
        const { getByTestId } = renderDecoded(element(tag, { src: "https://contoso.com/x", children: "body" }));

        expect(getByTestId("host")).toBeEmptyDOMElement();
    });

    it.each([
        "$$Symbol:react.portal",
        "$$Symbol:react.forward_ref",
        "$$Symbol:react.provider",
        "react.element"
    ])("does not rebuild nodes marked with %p", ($$typeof) => {
        const encoded = JSON.stringify({ $$typeof, type: "div", key: null, ref: null, props: { children: "hidden" } });

        expect(decodeComponentString(encoded)).toBeNull();
    });

    it("does not rebuild elements whose type is an encoded object", () => {
        const encoded = JSON.stringify({
            $$typeof: "$$Symbol:react.element",
            type: { $$typeof: "$$Symbol:react.forward_ref" },
            key: null,
            ref: null,
            props: {}
        });

        expect(decodeComponentString(encoded)).toBeNull();
    });

    it("keeps safe siblings when one nested child is unsafe", () => {
        const encoded = element("div", {
            children: [
                JSON.parse(element("script", { children: "alert(1)" }, null)),
                JSON.parse(element("span", { children: "safe" }, "s"))
            ]
        });
        const { getByTestId, getByText } = renderDecoded(encoded);

        expect(getByText("safe").tagName).toBe("SPAN");
        expect(getByTestId("host").querySelector("script")).toBeNull();
    });

    it("returns React nodes unchanged", () => {
        const node = <span>live</span>;

        expect(decodeComponentString(node)).toBe(node);
    });

    it("broadcasts ReactComponentParseFailed for invalid JSON", () => {
        const spy = jest.spyOn(BroadcastService, "postMessage").mockImplementation(() => undefined);

        expect(decodeComponentString("{not json")).toBeNull();
        expect(spy).toHaveBeenCalledWith(expect.objectContaining({ eventName: "ReactComponentParseFailed" }));
    });
});
