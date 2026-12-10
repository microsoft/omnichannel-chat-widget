import * as React from "react";

import { BroadcastService, ElementType } from "..";

import { ICustomEvent } from "../interfaces/ICustomEvent";
import { ReactNode } from "react";

// Encoded strings may only rebuild plain host elements and fragments.
// Other symbols, and tags or props that can run script or inject page content, are dropped.
const elementMarkers = ["$$Symbol:react.element", "$$Symbol:react.transitional.element"];
const fragmentMarker = "$$Symbol:react.fragment";
// Custom element names contain "-". They are rejected, because their props become DOM properties and can run upgrade code.
const hostTagPattern = /^[a-zA-Z][a-zA-Z0-9]*$/;
// "svg" and "math" are blocked because React switches child elements to the SVG or MathML namespace only below them.
// Without these roots, SVG and MathML names render as inert HTML unknown elements.
const blockedTags = new Set(["script", "iframe", "frame", "frameset", "object", "embed", "applet", "base", "link", "meta", "animate", "set", "style", "template", "noscript", "form", "svg", "math"]);
// Lower-case names. "is" is blocked because it upgrades a built-in tag to a custom element. HTML and text setters are a second guard.
const blockedProps = new Set(["dangerouslysetinnerhtml", "ref", "key", "children", "srcdoc", "__proto__", "innerhtml", "outerhtml", "innertext", "outertext", "textcontent", "is"]);
// Lower-case names of props that the browser treats as URLs.
const urlProps = new Set(["href", "src", "action", "formaction", "xlinkhref", "xlink:href", "poster", "data", "cite", "background", "codebase", "longdesc", "manifest", "ping", "profile", "dynsrc", "lowsrc"]);
const ignoredUrlCharsPattern = /[\u0000-\u0020\u007f-\u00a0]/g;
const scriptSchemes = ["javascript:", "vbscript:"];

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);

// Non-URL props are plain text and are kept. A URL prop must be a string that does not start with a script scheme.
const isSafePropValue = (name: string, value: unknown): boolean => {
    if (!urlProps.has(name.toLowerCase())) {
        return true;
    }
    if (typeof value !== "string") {
        return false;
    }
    const url = value.replace(ignoredUrlCharsPattern, "").toLowerCase();
    return !scriptSchemes.some((scheme) => url.startsWith(scheme));
};

const sanitizeProps = (props: unknown): JsonObject => {
    const safeProps: JsonObject = {};
    if (!isObject(props)) return safeProps;
    for (const [name, value] of Object.entries(props)) {
        if (blockedProps.has(name.toLowerCase()) || /^on/i.test(name) || !isSafePropValue(name, value)) continue;
        safeProps[name] = value;
    }
    return safeProps;
};

const sanitizeNode = (node: unknown): ReactNode => {
    if (node === null || node === undefined || typeof node === "boolean" || typeof node === "number" || typeof node === "string") {
        return node as ReactNode;
    }
    if (Array.isArray(node)) {
        return node.map(sanitizeNode);
    }
    if (!isObject(node) || typeof node.$$typeof !== "string" || !elementMarkers.includes(node.$$typeof)) {
        return null;
    }

    const isFragment = node.type === fragmentMarker;
    const isHostElement = typeof node.type === "string" && hostTagPattern.test(node.type) && !blockedTags.has(node.type.toLowerCase());
    if (!isFragment && !isHostElement) {
        return null;
    }

    const type: string | typeof React.Fragment = isFragment ? React.Fragment : node.type as string;
    const rawProps = isObject(node.props) ? node.props : {};
    const props: JsonObject = isFragment ? {} : sanitizeProps(rawProps);
    if (typeof node.key === "string" || typeof node.key === "number") {
        props.key = node.key;
    }
    if (rawProps.children === undefined) {
        return React.createElement(type, props);
    }
    const children = Array.isArray(rawProps.children) ? rawProps.children.map(sanitizeNode) : [sanitizeNode(rawProps.children)];
    return React.createElement(type, props, ...children);
};

export const decodeComponentString = (element: ReactNode | string): ReactNode => {
    if (!element) return null; 
    
    if (typeof element === "string") {
        try {
            return sanitizeNode(JSON.parse(element));
        } catch {
            const customEvent: ICustomEvent = {
                elementType: ElementType.Utility,
                eventName: "ReactComponentParseFailed"
            };
            BroadcastService.postMessage(customEvent);
            return null;
        }
    } else {
        return element;
    }
};