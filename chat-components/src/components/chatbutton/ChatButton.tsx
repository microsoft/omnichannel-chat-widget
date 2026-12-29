import { IIconStyles, ILabelStyles, IStackStyles, Icon, Label, Stack } from "@fluentui/react";
import React, { useCallback, useState } from "react";

import { BroadcastService } from "../../services/BroadcastService";
import { ElementType, EventNames, HiddenTextStyles, Ids, KeyCodes } from "../../common/Constants";
import type { IChatButtonProps } from "./interfaces/IChatButtonProps";
import { ICustomEvent } from "../../interfaces/ICustomEvent";
import { decodeComponentString } from "../../common/decodeComponentString";
import { defaultChatButtonControlProps } from "./common/defaultProps/defaultChatButtonControlProps";
import { defaultChatButtonGeneralStyles } from "./common/defaultStyles/defaultChatButtonGeneralStyles";
import { defaultChatButtonIconContainerStyles } from "./common/defaultStyles/defaultChatButtonIconContainerStyles";
import { defaultChatButtonNotificationBubbleStyles } from "./common/defaultStyles/defaultChatButtonNotificationBubbleStyles";
import { defaultChatButtonSubTitleStyles } from "./common/defaultStyles/defaultChatButtonSubTitleStyles";
import { defaultChatButtonTextContainerStyles } from "./common/defaultStyles/defaultChatButtonTextContainerStyles";
import { defaultChatButtonTitleStyles } from "./common/defaultStyles/defaultChatButtonTitleStyles";

// The host sizes the iframe to the button, so a callout outside it would be clipped.
const fullTextStyles: React.CSSProperties = {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    minHeight: "100%",
    boxSizing: "border-box",
    display: "flex",
    padding: "3px 8px",
    backgroundColor: "#242424",
    color: "#fff",
    font: "14px/17px 'Segoe UI', Arial, sans-serif",
    textAlign: "center",
    whiteSpace: "normal",
    overflowWrap: "anywhere"
};

// Returns true when the unread-message count represents a positive number.
// Defensive against non-strict callers that may pass " 0 ", "0.0", "" or a
// stringified numeric 0; only a finite count strictly greater than zero counts
// as "unread" for both the notification bubble and the synthesized aria-label.
function hasUnreadMessages(unreadMessageCount: string | undefined): boolean {
    if (unreadMessageCount === undefined || unreadMessageCount === null) {
        return false;
    }
    const parsed = Number(unreadMessageCount);
    return Number.isFinite(parsed) && parsed > 0;
}

function NotificationBubble(props: IChatButtonProps, parentId: string) {
    const notificationBubbleStyles: ILabelStyles = {
        root: Object.assign({}, defaultChatButtonNotificationBubbleStyles, props.styleProps?.notificationBubbleStyleProps)
    };

    const unreadMessageCount = props.controlProps?.unreadMessageCount ?? defaultChatButtonControlProps?.unreadMessageCount  ;
    if (hasUnreadMessages(unreadMessageCount)) {
        return (decodeComponentString(props.componentOverrides?.notificationBubble) || 
            <Stack
                aria-live="polite" 
                styles={notificationBubbleStyles}
                aria-label={props.controlProps?.ariaLabelUnreadMessageString ? props.controlProps?.ariaLabelUnreadMessageString : defaultChatButtonControlProps.ariaLabelUnreadMessageString}
                className={props.styleProps?.classNames?.notificationBubbleClassName}
                id={parentId + "-notification-bubble"}>
                {unreadMessageCount}
                <span style={HiddenTextStyles}>{props.controlProps?.unreadMessageString ? props.controlProps?.unreadMessageString : defaultChatButtonControlProps.unreadMessageString}</span>
            </Stack>
        );
    }
    return null;
}

function IconContainer(props: IChatButtonProps, parentId: string) {
    const iconContainerStyles: IIconStyles = {
        root: Object.assign({}, defaultChatButtonIconContainerStyles, props.styleProps?.iconStyleProps)
    };

    return (decodeComponentString(props.componentOverrides?.iconContainer) || 
        <Icon
            className={props.styleProps?.classNames?.iconContainerClassName}
            styles={iconContainerStyles}
            id={parentId + "-icon-container"} >
        </Icon>
    );
}

function TextContainer(props: IChatButtonProps, parentId: string) {
    const textContainerStyles: ILabelStyles = {
        root: Object.assign({}, defaultChatButtonTextContainerStyles, props.styleProps?.textContainerStyleProps)
    };

    const titleStyles: ILabelStyles = {
        root: Object.assign({}, defaultChatButtonTitleStyles, props.styleProps?.titleStyleProps)
    };

    const subtitleStyles: ILabelStyles = {
        root: Object.assign({}, defaultChatButtonSubTitleStyles, props.styleProps?.subtitleStyleProps)
    };

    const hideChatTitle = props.controlProps?.hideChatTitle ?? defaultChatButtonControlProps?.hideChatTitle;
    const hideChatSubtitle = props.controlProps?.hideChatSubtitle ?? defaultChatButtonControlProps?.hideChatSubtitle;
    const titleDir = props.controlProps?.dir ?? defaultChatButtonControlProps?.dir;
    const titleText = props.controlProps?.titleText ?? defaultChatButtonControlProps?.titleText;
    const subtitleDir = props.controlProps?.dir ?? defaultChatButtonControlProps?.dir;
    const subtitleText = props.controlProps?.subtitleText ?? defaultChatButtonControlProps?.subtitleText;

    // internal tracking: when the default title / subtitle Labels are used, hide the
    // text container subtree from the accessibility tree. The button container
    // owns a consolidated aria-label that already announces the same text, so
    // exposing the inner Labels causes NVDA / JAWS browse-mode to land on the
    // same announcement multiple times. Customer overrides for title /
    // subtitle keep their default a11y behavior so they can manage their own
    // accessible names.
    const hideTextFromA11yTree = !props.componentOverrides?.title && !props.componentOverrides?.subtitle;

    return (decodeComponentString(props.componentOverrides?.textContainer) ||
        <Stack
            styles={textContainerStyles}
            className={props.styleProps?.classNames?.textContainerClassName}
            id={parentId + "-text-container"}
            aria-hidden={hideTextFromA11yTree || undefined}
        >
                
            {!hideChatTitle && (decodeComponentString(props.componentOverrides?.title) || 
                <Label
                    styles={titleStyles}
                    dir={titleDir}
                    className={props.styleProps?.classNames?.titleClassName}
                    id={parentId + "-title"}>
                    {titleText}
                </Label> ) }

            {!hideChatSubtitle && (decodeComponentString(props.componentOverrides?.subtitle) || 
                <Label 
                    styles={subtitleStyles}
                    dir={subtitleDir}
                    className={props.styleProps?.classNames?.subtitleClassName}
                    id={parentId + "-subtitle"}>
                    {subtitleText}
                </Label> )}
        </Stack>
    );
}

function ChatButton(props: IChatButtonProps) {
    const [showFullText, setShowFullText] = useState(false);
    const elementId = props.controlProps?.id ?? Ids.DefaultChatButtonId;
    const defaultRole = props.controlProps?.role ?? defaultChatButtonControlProps?.role;
    const containersDir = props.controlProps?.dir ?? defaultChatButtonControlProps?.dir;
    const hideChatButton = props.controlProps?.hideChatButton ?? defaultChatButtonControlProps?.hideChatButton;
    const hideChatIcon = props.controlProps?.hideChatIcon ?? defaultChatButtonControlProps?.hideChatIcon;
    const hideChatTextContainer = props.controlProps?.hideChatTextContainer ?? defaultChatButtonControlProps?.hideChatTextContainer;
    const hideNotificationBubble = props.controlProps?.hideNotificationBubble ?? defaultChatButtonControlProps?.hideNotificationBubble;

    // internal tracking: when the consumer has not supplied a custom aria-label and
    // the default title / subtitle Labels are in play, synthesize a single
    // consolidated aria-label from the visible text so NVDA / JAWS browse
    // mode lands on the role=button container exactly once. The text
    // container is also marked aria-hidden in TextContainer so the inner
    // labels do not produce additional virtual-cursor stops.
    const titleText = props.controlProps?.titleText ?? defaultChatButtonControlProps?.titleText;
    const subtitleText = props.controlProps?.subtitleText ?? defaultChatButtonControlProps?.subtitleText;
    const hideChatTitle = props.controlProps?.hideChatTitle ?? defaultChatButtonControlProps?.hideChatTitle;
    const hideChatSubtitle = props.controlProps?.hideChatSubtitle ?? defaultChatButtonControlProps?.hideChatSubtitle;
    const unreadMessageCount = props.controlProps?.unreadMessageCount ?? defaultChatButtonControlProps?.unreadMessageCount;
    const ariaLabelUnreadMessageString = props.controlProps?.ariaLabelUnreadMessageString ?? defaultChatButtonControlProps?.ariaLabelUnreadMessageString;
    const usesDefaultLabels = !hideChatTextContainer
        && !props.componentOverrides?.textContainer
        && !props.componentOverrides?.title
        && !props.componentOverrides?.subtitle;
    const synthesizedAriaLabel = usesDefaultLabels
        ? [
            !hideNotificationBubble && hasUnreadMessages(unreadMessageCount)
                ? `${unreadMessageCount} ${ariaLabelUnreadMessageString ?? ""}`.trim()
                : "",
            !hideChatTitle ? titleText : "",
            !hideChatSubtitle ? subtitleText : ""
        ].filter(Boolean).join(" ").trim()
        : "";
    const defaultAriaLabel = props.controlProps?.ariaLabel
        ?? defaultChatButtonControlProps.ariaLabel
        ?? (synthesizedAriaLabel || undefined);

    const displayFullText = showFullText && usesDefaultLabels;
    const chatButtonGroupStyles: IStackStyles = {
        root: Object.assign({}, defaultChatButtonGeneralStyles, props.styleProps?.generalStyleProps,
            displayFullText && { borderRadius: "8px", contain: "layout", overflowY: "auto", overflowX: "hidden" })
    };

    const handleInitiateChatClick = useCallback(() => {
        if(props.controlProps?.onClick){
            const customEvent: ICustomEvent = {
                elementType: ElementType.ChatButton,
                elementId: elementId,
                eventName: EventNames.OnClick
            };
            BroadcastService.postMessage(customEvent);
            props.controlProps.onClick();
        }        
    }, []);

    const revealTruncatedText = (e: React.SyntheticEvent<HTMLElement>) => {
        if (!usesDefaultLabels || displayFullText) return;
        const labels = e.currentTarget.querySelectorAll("label");
        setShowFullText(Array.from(labels).some(label =>
            (label.id === elementId + "-title" || label.id === elementId + "-subtitle") &&
            label.scrollWidth > label.clientWidth
        ));
    };

    const hideFullText = (e: React.SyntheticEvent<HTMLElement>) => {
        if (displayFullText && (e.type === "keydown" || !e.currentTarget.matches(":hover, :focus-within"))) {
            e.currentTarget.scrollTop = 0;
            setShowFullText(false);
        }
    };

    const handleInputKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
        if (e.code === KeyCodes.ENTER || e.code === KeyCodes.SPACE) {
            handleInitiateChatClick();
        } else if (e.key === KeyCodes.ESCAPE) {
            hideFullText(e);
        }
    };

    return (
        <>
            {!hideChatButton && 
            <Stack horizontal
                id={elementId}
                dir={containersDir}
                styles={chatButtonGroupStyles}
                tabIndex={0}
                role={defaultRole}
                onClick={handleInitiateChatClick}
                onKeyDown={handleInputKeyDown}
                onMouseEnter={revealTruncatedText}
                onFocus={revealTruncatedText}
                onMouseLeave={hideFullText}
                onBlur={hideFullText}
                aria-label={defaultAriaLabel}>
                {!hideChatIcon && IconContainer(props, elementId)}
                {!hideNotificationBubble && NotificationBubble(props, elementId)}
                {!hideChatTextContainer && TextContainer(props, elementId)}
                {displayFullText &&
                    <div aria-hidden="true" style={fullTextStyles}>
                        <div style={{ margin: "auto" }}>
                            {!hideChatTitle && <strong>{titleText}</strong>}
                            {!hideChatSubtitle && <div>{subtitleText}</div>}
                        </div>
                    </div>}
            </Stack>}
        </>
    );
}

export default ChatButton;