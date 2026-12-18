import { IPreChatSurveyPaneProps } from "@microsoft/omnichannel-chat-components/lib/types/components/prechatsurveypane/interfaces/IPreChatSurveyPaneProps";
import type { StartCache } from "../../livechatwidget/common/cachedChatRestore";

export interface IPreChatSurveyPaneStatefulParams {
    surveyProps?: IPreChatSurveyPaneProps;
    selectStartCache?: () => StartCache | undefined;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    initStartChat: (params?: any, persistedState?: any, selection?: StartCache) => Promise<void>;
}