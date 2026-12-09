import * as React from "react";

import { BroadcastService, ElementType } from "..";

import { ICustomEvent } from "../interfaces/ICustomEvent";
import { ReactNode } from "react";

// Encoded strings may only rebuild plain host elements and fragments.
// Other symbols, and tags or props that can run script, are dropped.
const elementMarkers = ["$$Symbol:react.element", "$$Symbol:react.transitional.element"];
const fragmentMarker = "$$Symbol:react.fragment";
const hostTagPattern = /^[a-zA-Z][a-zA-Z0-9-]*$/;
const blockedTags = new Set(["script", "iframe", "frame", "frameset", "object", "embed", "applet", "base", "link", "meta", "animate", "set"]);
const blockedProps = new Set(["dangerouslySetInnerHTML", "ref", "key", "children", "srcDoc", "srcdoc", "__proto__"]);
const ignoredUrlCharsPattern = /[\u0000-\u0020\u007f-\u00a0]/g;
const scriptUrlPattern = /(javascript|vbscript):/i;

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);

const isSafePropValue = (value: unknown): boolean => {
    if (typeof value === "string") {
        return !scriptUrlPattern.test(value.replace(ignoredUrlCharsPattern, ""));
    }
    if (Array.isArray(value)) {
        return value.every(isSafePropValue);
    }
    if (isObject(value)) {
        return Object.values(value).every(isSafePropValue);
    }
    return true;
};

const sanitizeProps = (props: unknown): JsonObject => {
    const safeProps: JsonObject = {};
    if (!isObject(props)) return safeProps;
    for (const [name, value] of Object.entries(props)) {
        if (blockedProps.has(name) || /^on/i.test(name) || !isSafePropValue(value)) continue;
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