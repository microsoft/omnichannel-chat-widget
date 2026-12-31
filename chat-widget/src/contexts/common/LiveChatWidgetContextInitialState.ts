import { ConfirmationState, Constants, ConversationEndEntity, StorageType } from "../../common/Constants";
import { getWidgetCacheIdfromProps, isNullOrUndefined } from "../../common/utils";

import { ConversationState } from "./ConversationState";
import { ILiveChatWidgetContext } from "./ILiveChatWidgetContext";
import { ILiveChatWidgetProps } from "../../components/livechatwidget/interfaces/ILiveChatWidgetProps";
import { StartChatFailureType } from "./StartChatFailureType";
import { defaultClientDataStoreProvider } from "../../common/storage/default/defaultClientDataStoreProvider";
import { defaultMiddlewareLocalizedTexts } from "../../components/webchatcontainerstateful/common/defaultProps/defaultMiddlewareLocalizedTexts";
import { defaultWebChatStyles } from "../../components/webchatcontainerstateful/common/defaultStyles/defaultWebChatStyles";
import { isCachedChatRestorable } from "../../components/livechatwidget/common/isCachedChatRestorable";

export const getLiveChatWidgetContextInitialState = (props: ILiveChatWidgetProps) => {

    const isOutsideOperatingHours = (): boolean => {
        return props.chatConfig?.LiveWSAndLiveChatEngJoin?.OutOfOperatingHours?.toString().toLowerCase() === "true";
    };

    const widgetCacheId = getWidgetCacheIdfromProps(props);
    const cacheTtlInMins = props?.controlProps?.cacheTtlInMins ?? Constants.CacheTtlInMinutes;
    const storageType = props?.useSessionStorage === true ? StorageType.sessionStorage : StorageType.localStorage;
    const initialState = defaultClientDataStoreProvider(cacheTtlInMins, storageType).getData(widgetCacheId);

    if (!isNullOrUndefined(initialState)) {
        const initialStateFromCache: ILiveChatWidgetContext = JSON.parse(initialState);
        const outsideOperatingHours = isOutsideOperatingHours();

        /*
        * this step is needed to avoid the pre-chat pane to be injected in the DOM when the widget is reloaded, because wont be visible
        * and it will be blocking all elements behind it
        * as part of the flow, the pre-chat will be detected and then it will be displayed properly 
        * this case is only and only for pre-chat pane.
        * **/
        if (initialStateFromCache.appStates.conversationState === ConversationState.Prechat
            || initialStateFromCache.appStates.conversationState === ConversationState.OutOfOffice
            || (outsideOperatingHours && 
                initialStateFromCache.appStates.conversationState !== ConversationState.Active &&
                !isCachedChatRestorable(initialStateFromCache))) {
            initialStateFromCache.appStates.conversationState = ConversationState.Closed;
            // if we are resetting the conversation state, there is no point to obtain minimized state from cache
            initialStateFromCache.appStates.isMinimized = undefined;
        }
        // we are always setting the chatConfig from the props to avoid any issues with the cache
        initialStateFromCache.domainStates.liveChatConfig = props.chatConfig;
        // Cache the result of isOutsideOperatingHours() to ensure consistency
        initialStateFromCache.appStates.outsideOperatingHours = outsideOperatingHours;
        // Backward compatibility: if botAvatarInitials not cached (older sessions), seed with default
        if (!initialStateFromCache.domainStates.botAvatarInitials) {
            initialStateFromCache.domainStates.botAvatarInitials = defaultWebChatStyles.botAvatarInitials as string;
        }
        // Default isUserAuthenticated to false if not present in cache
        if (initialStateFromCache.appStates.isUserAuthenticated === undefined) {
            initialStateFromCache.appStates.isUserAuthenticated = false;
        }
        // internal tracking: transient modal pane visibility must NOT survive a page
        // reload. If `showConfirmationPane` / `showEmailTranscriptPane` are
        // restored as `true`, the corresponding pane re-mounts and installs
        // its focus trap (and sets sibling tabindex=-1). The user has no
        // context for why the modal appeared and Tab from the host page can
        // no longer traverse out of the widget. Always start cold for these
        // ephemeral UI flags.
        if (initialStateFromCache.uiStates) {
            initialStateFromCache.uiStates.showConfirmationPane = false;
            initialStateFromCache.uiStates.showEmailTranscriptPane = false;
        }
        return initialStateFromCache;
    }

    const LiveChatWidgetContextInitialState: ILiveChatWidgetContext = {
        domainStates: {
            liveChatConfig: props.chatConfig,
            widgetElementId: "",
            // Map of citation id => content injected by citations middleware
            citations: {},
            renderingMiddlewareProps: props.webChatContainerProps?.renderingMiddlewareProps,
            middlewareLocalizedTexts: defaultMiddlewareLocalizedTexts,
            preChatSurveyResponse: "{}",
            chatToken: undefined,
            postChatContext: undefined,
            telemetryInternalData: {},
            globalDir: "ltr",
            liveChatContext: undefined,
            customContext: undefined,
            widgetSize: undefined,
            widgetInstanceId: "",
            initialChatSdkRequestId: "",
            transcriptRequestId: "",
            confirmationPaneConfirmedOptionClicked: false,
            confirmationState: ConfirmationState.NotSet,
            startChatFailureType: StartChatFailureType.Generic,
            botAvatarInitials: defaultWebChatStyles.botAvatarInitials as string
        },
        appStates: {
            conversationState: ConversationState.Closed,
            isMinimized: undefined,
            previousElementIdOnFocusBeforeModalOpen: null,
            startChatFailed: false,
            outsideOperatingHours: isOutsideOperatingHours(),
            preChatResponseEmail: "",
            isAudioMuted: null,
            newMessage: false,
            hideStartChatButton: false,
            reconnectId: undefined,
            proactiveChatStates: {
                proactiveChatBodyTitle: "",
                proactiveChatEnablePrechat: false,
                proactiveChatInNewWindow: false
            },
            e2vvEnabled: false,
            unreadMessageCount: 0,
            conversationEndedBy: ConversationEndEntity.NotSet,
            chatDisconnectEventReceived: false,
            selectedSurveyMode: null,
            postChatParticipantType: undefined,
            isConversationalSurvey: false,
            isConversationalSurveyEnabled: false,
            isUserAuthenticated: false
        },
        uiStates: {
            showConfirmationPane: false,
            showStartChatErrorPane: false,
            showEmailTranscriptPane: false,
            showCallingPopup: false,
            isIncomingCall: true,
            disableVideoCall: true,
            disableRemoteVideo: true,
            disableSelfVideo: true,
            focusChatButton: false
        }
    };

    return LiveChatWidgetContextInitialState;
};