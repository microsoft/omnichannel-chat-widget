import { HtmlAttributeNames, Regex } from "../../common/Constants";
import { ConversationStage, LogLevel, TelemetryEvent } from "../../common/telemetry/TelemetryConstants";
import React, { Dispatch, FocusEvent, useEffect, useRef, useState } from "react";
import { ChatCacheBusyError, createTimer, extractPreChatSurveyResponseValues, findAllFocusableElement, getStateFromCache, getWidgetCacheId, isUndefinedOrEmpty, parseAdaptiveCardPayload } from "../../common/utils";

import { ConversationState } from "../../contexts/common/ConversationState";
import { ILiveChatWidgetAction } from "../../contexts/common/ILiveChatWidgetAction";
import { ILiveChatWidgetContext } from "../../contexts/common/ILiveChatWidgetContext";
import { IPreChatSurveyPaneControlProps } from "@microsoft/omnichannel-chat-components/lib/types/components/prechatsurveypane/interfaces/IPreChatSurveyPaneControlProps";
import { IPreChatSurveyPaneStatefulParams } from "./interfaces/IPreChatSurveyPaneStatefulParams";
import { IPreChatSurveyPaneStyleProps } from "@microsoft/omnichannel-chat-components/lib/types/components/prechatsurveypane/interfaces/IPreChatSurveyPaneStyleProps";
import { IStyle } from "@fluentui/react";
import { ITimer } from "../../common/interfaces/ITimer";
import { LiveChatWidgetActionType } from "../../contexts/common/LiveChatWidgetActionType";
import MarkdownIt from "markdown-it";
import { PreChatSurveyPane } from "@microsoft/omnichannel-chat-components";
import StartChatOptionalParams from "@microsoft/omnichannel-chat-sdk/lib/core/StartChatOptionalParams";
import { TelemetryHelper } from "../../common/telemetry/TelemetryHelper";
import { defaultGeneralPreChatSurveyPaneStyleProps } from "./common/defaultStyles/defaultGeneralPreChatSurveyPaneStyleProps";
import { defaultPreChatSurveyLocalizedTexts } from "./common/defaultProps/defaultPreChatSurveyLocalizedTexts";
import useChatContextStore from "../../hooks/useChatContextStore";

declare global {
    interface Window {
        markdownit: typeof MarkdownIt;
    }
}

let uiTimer : ITimer;

const getFocusedElementAnnouncement = (element: HTMLElement): string => {
    const ariaLabel = element.getAttribute(HtmlAttributeNames.ariaLabel);
    if (ariaLabel) {
        return ariaLabel.trim();
    }

    const ariaLabelledBy = element.getAttribute(HtmlAttributeNames.ariaLabelledby);
    if (ariaLabelledBy) {
        const labelledByText = ariaLabelledBy
            .split(/\s+/)
            .map((id) => document.getElementById(id)?.textContent?.trim())
            .filter(Boolean)
            .join(" ");
        if (labelledByText) {
            return labelledByText;
        }
    }

    if (element.id) {
        const label = Array.from(document.querySelectorAll("label"))
            .find((candidate) => candidate.htmlFor === element.id || candidate.getAttribute("for") === element.id);
        if (label?.textContent) {
            return label.textContent.trim();
        }
    }

    const parentLabel = element.closest("label");
    if (parentLabel?.textContent) {
        return parentLabel.textContent.trim();
    }

    return element.textContent?.trim() ?? "";
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const PreChatSurveyPaneStateful = (props: IPreChatSurveyPaneStatefulParams) => {

    useEffect(() => {
        uiTimer = createTimer();
        TelemetryHelper.logLoadingEventToAllTelemetry(LogLevel.INFO, {
            Event: TelemetryEvent.UXPrechatPaneStart,
            Description: "Prechat survey pane loading started.",
            CustomProperties: {
                ConversationStage: ConversationStage.Initialization
            }
        });
    }, []);
    
    // Set MarkDown global variable to be used for prechat adaptive cards
    window.markdownit = MarkdownIt;

    const [state, dispatch]: [ILiveChatWidgetContext, Dispatch<ILiveChatWidgetAction>] = useChatContextStore();
    const { surveyProps, initStartChat } = props;
    const [preChatFocusAnnouncement, setPreChatFocusAnnouncement] = useState("");
    const liveRegionUpdateTimeout = useRef<number | undefined>();
    const generalStyleProps: IStyle = Object.assign({}, defaultGeneralPreChatSurveyPaneStyleProps, surveyProps?.styleProps?.generalStyleProps,
        { display: state.appStates.isMinimized ? "none" : "" });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const setPreChatResponseEmail = (preChatResponse: { index: number, label: any, id: any, value: string }[]) => {
        if (preChatResponse) {
            for (let index = 0; index < preChatResponse.length; index++) {
                if ((new RegExp(Regex.EmailRegex)).test(preChatResponse[index].value)) {
                    dispatch({ type: LiveChatWidgetActionType.SET_PRECHAT_RESPONSE_EMAIL, payload: preChatResponse[index].value });
                }
            }
        }
    };

    const getAdaptiveCardPayload = (payload: string, requiredFieldMissingMessage: string) => {
        try {
            return parseAdaptiveCardPayload(payload, requiredFieldMissingMessage);
        } catch (ex) {
            TelemetryHelper.logConfigDataEvent(LogLevel.ERROR, {
                Event: TelemetryEvent.ParseAdaptiveCardFailed,
                Description: "Adaptive Card JSON Parse Failed.",
                ExceptionDetails: {
                    exception: ex
                }
            });
        }
    };

    const requiredFieldMissingMessage = props.surveyProps?.controlProps?.requiredFieldMissingMessage ?? defaultPreChatSurveyLocalizedTexts.PRECHAT_REQUIRED_FIELD_MISSING_MESSAGE;
    const controlProps: IPreChatSurveyPaneControlProps = {
        id: "oc-lcw-prechatsurvey-pane",
        dir: state.domainStates.globalDir,
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        payload: getAdaptiveCardPayload(state.domainStates.preChatSurveyResponse, requiredFieldMissingMessage!),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        onSubmit: async (values: { index: number, label: any, id: any, value: string }[]) => {
            TelemetryHelper.logActionEventToAllTelemetry(LogLevel.INFO, {
                Event: TelemetryEvent.PrechatSubmitted,
                Description: "Prechat survey submitted.",
                CustomProperties: {
                    ConversationStage: ConversationStage.Initialization
                }
            });
            try {
                const widgetInstanceId = getWidgetCacheId(state.domainStates?.telemetryInternalData?.orgId ?? "",
                    state.domainStates.telemetryInternalData?.widgetId ?? "", state.domainStates.widgetInstanceId ?? "");
                const persistedState = getStateFromCache(widgetInstanceId, undefined, true);
                let optionalParams: StartChatOptionalParams = {};

                //Connect to Active chats and chat is not popout
                if (persistedState &&
                    !isUndefinedOrEmpty(persistedState?.domainStates?.liveChatContext) &&
                    persistedState?.appStates?.conversationState === ConversationState.Active &&
                    state?.appStates?.hideStartChatButton === false) {
                    optionalParams = { liveChatContext: persistedState?.domainStates?.liveChatContext };

                    await initStartChat(optionalParams, persistedState);
                } else {
                    dispatch({ type: LiveChatWidgetActionType.SET_CONVERSATION_STATE, payload: ConversationState.Loading });
                    const prechatResponseValues = extractPreChatSurveyResponseValues(state.domainStates.preChatSurveyResponse, values);

                    optionalParams = {
                        preChatResponse: prechatResponseValues
                    };

                    setPreChatResponseEmail(values);

                    await initStartChat(optionalParams);
                }
            } catch (ex) {
                if (ex instanceof ChatCacheBusyError) {
                    TelemetryHelper.logConfigDataEvent(LogLevel.WARN, {
                        Event: TelemetryEvent.ClientDataStoreProviderFailed,
                        Description: "Pre-chat submission deferred because the chat cache changed during the read."
                    });
                    return;
                }
                TelemetryHelper.logActionEvent(LogLevel.ERROR, {
                    Event: TelemetryEvent.PreChatSurveyStartChatMethodFailed,
                    Description: "PreChat survey start chat failed.",
                    ExceptionDetails: {
                        exception: `PreChat survey start chat failed: ${ex}`
                    }
                });
            }
        },
        ...surveyProps?.controlProps
    };

    const styleProps: IPreChatSurveyPaneStyleProps = {
        ...surveyProps?.styleProps,
        generalStyleProps: generalStyleProps
    };

    const announceFocusedElement = (event: FocusEvent<HTMLDivElement>) => {
        if (liveRegionUpdateTimeout.current) {
            window.clearTimeout(liveRegionUpdateTimeout.current);
        }

        const announcement = getFocusedElementAnnouncement(event.target as HTMLElement);
        setPreChatFocusAnnouncement("");
        liveRegionUpdateTimeout.current = window.setTimeout(() => {
            setPreChatFocusAnnouncement(announcement);
        }, 0);
    };

    useEffect(() => {
        // Set Aria-Label Attribute for Inputs
        const adaptiveCardElements = document.getElementsByClassName(HtmlAttributeNames.adaptiveCardClassName);
        if (adaptiveCardElements && adaptiveCardElements.length > 0) {
            const children = adaptiveCardElements[0].children;
            let value = "";
            for (let index = 0; index < children.length; index++) {
                const current = children[index];
                if (current && current.className == HtmlAttributeNames.adaptiveCardTextBlockClassName) {
                    value = current.innerHTML;
                    if (current.childElementCount > 0) {
                        const paragraph = current.children[0];
                        if (paragraph.tagName.toLowerCase() == HtmlAttributeNames.pTagName) {
                            value = paragraph.innerHTML;
                        }
                    }
                }

                if (current && current.tagName.toLowerCase() == HtmlAttributeNames.div && current.childElementCount > 0) {
                    const input = current.children[0].children;
                    if (input?.length > 0
                        && input[0].className != HtmlAttributeNames.adaptiveCardToggleInputClassName
                        && input[0].className != HtmlAttributeNames.adaptiveCardActionSetClassName) {
                        input[0].setAttribute(HtmlAttributeNames.ariaLabel, value);
                    }
                }
            }
        }

        TelemetryHelper.logLoadingEvent(LogLevel.INFO, { Event: TelemetryEvent.PrechatSurveyLoaded });
        TelemetryHelper.logLoadingEventToAllTelemetry(LogLevel.INFO, {
            Event: TelemetryEvent.UXPrechatPaneCompleted,
            ElapsedTimeInMilliseconds: uiTimer.milliSecondsElapsed,
            Description: "Prechat survey pane loading completed.",
            CustomProperties: {
                ConversationStage: ConversationStage.Initialization
            }
        });
    }, []);

    // Set focus to the first element
    useEffect(() => {
        if (!state.appStates.isMinimized) {
            const firstElement: HTMLElement[] | null = findAllFocusableElement(`#${controlProps.id}`);
            if (firstElement && firstElement[0]) {
                firstElement[0].focus();
            }
        }
    }, [state.appStates.isMinimized]);

    useEffect(() => () => {
        if (liveRegionUpdateTimeout.current) {
            window.clearTimeout(liveRegionUpdateTimeout.current);
        }
    }, []);
    
    return (
        // Bug 6525143 / Bug 6423684: the LiveChatWidget container is a centered
        // flex column (HeaderStateful first, this pane second) with
        // justifyContent: center and clipped overflow. Sizing this focus-capture
        // wrapper to height: 100% makes it 100% of the ENTIRE container rather than
        // the space remaining below the header, so header + pane overflow the
        // container and the centered column splits the overflow top & bottom -
        // clipping the header's top edge. Instead, fill only the remaining space
        // with flex (flex: 1 1 auto + minHeight: 0) and lay out as a column so the
        // header stays fully visible while the inner pane (a flex child that grows
        // via flexGrow/flexBasis - see defaultGeneralPreChatSurveyPaneStyleProps)
        // fills the leftover area and scrolls, instead of collapsing to its
        // intrinsic content size.
        <div onFocusCapture={announceFocusedElement} style={{ width: "100%", flex: "1 1 auto", minHeight: 0, display: "flex", flexDirection: "column" }}>
            {/* prechat-stale-live-region: prechat pane owns a managed polite live region
                so that focus changes inside the survey don't carry the
                previous focus's announcement (Narrator was reading
                stale text before the newly-focused checkbox label).
                Focus updates clear and replace this text so stale labels
                are not re-announced. */}
            <div
                role="status"
                aria-live="polite"
                aria-atomic="true"
                style={{
                    position: "absolute",
                    width: "1px",
                    height: "1px",
                    margin: "-1px",
                    padding: 0,
                    border: 0,
                    clip: "rect(0, 0, 0, 0)",
                    overflow: "hidden",
                    whiteSpace: "nowrap"
                }}>
                {preChatFocusAnnouncement}
            </div>
            <PreChatSurveyPane
                controlProps={controlProps}
                styleProps={styleProps} />
        </div>
    );
};

export default PreChatSurveyPaneStateful;
