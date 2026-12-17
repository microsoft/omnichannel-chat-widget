# Omnichannel Live Chat Widget UI Components

[![npm Release](https://github.com/microsoft/omnichannel-chat-widget/actions/workflows/npm-release.yml/badge.svg)](https://github.com/microsoft/omnichannel-chat-widget/actions/workflows/npm-release.yml)
[![npm version](https://img.shields.io/npm/v/@microsoft/omnichannel-chat-widget)](https://www.npmjs.com/package/@microsoft/omnichannel-chat-widget)

[@microsoft/omnichannel-chat-widget](https://www.npmjs.com/package/@microsoft/omnichannel-chat-widget) is a React-based UI component library which allows you to build your own live chat widget experience using [@microsoft/omnichannel-chat-sdk](https://www.npmjs.com/package/@microsoft/omnichannel-chat-sdk).

> NEW! Check out our new [Developer Guide](https://github.com/microsoft/omnichannel-chat-widget/blob/main/docs/customizations/getstarted.md), which has detailed explanations of all component interfaces accompanied with sample code.

## Table of Contents

1. [Introduction](#introduction)
1. [Installation](#installation)
1. [WebChat dependency constraint](#webchat-dependency-constraint)
1. [Example Usage](#example-usage)
1. [Bot authentication and the sign-in card](#bot-authentication-and-the-sign-in-card)
1. [Components](#components)
1. [See Also](#see-also)

## Introduction

Omnichannel Live Chat Widget UI Components offers a re-usable component-based library to help create a custom chat widget that can be connected to the Dynamics 365 Customer Service experience.

For more information about Live Chat Widget, see [here](https://docs.microsoft.com/en-us/dynamics365/customer-service/set-up-chat-widget).

## Installation

```powershell
npm i @microsoft/omnichannel-chat-sdk
npm i @microsoft/omnichannel-chat-widget
```

or

```powershell
yarn add @microsoft/omnichannel-chat-sdk
yarn add @microsoft/omnichannel-chat-widget
```

The repo also contains the ```@microsoft/omnichannel-chat-components``` package, which is a collection of UI components. The ```@microsoft/omnichannel-chat-widget``` package is an integration of the Chat SDK and the UI components. To install the UI components separately, do

```powershell
npm i @microsoft/omnichannel-chat-components
```

or

```powershell
yarn add @microsoft/omnichannel-chat-components
```

This package requires Node.js `>=22.12.0` for consumer builds. Node 20 is not supported.

For a production application, pin these exact versions. The widget and components versions are stable. Chat Widget 2.0.2 depends on the prerelease SDK build `2.0.2-main.355218f`, so pin that SDK version until a stable SDK release replaces it.

```bash
npm install --save-exact @microsoft/omnichannel-chat-widget@2.0.2 @microsoft/omnichannel-chat-components@1.2.1 @microsoft/omnichannel-chat-sdk@2.0.2-main.355218f
```

`2.0.2` release date is 2026-12-16. Official support ends on 2027-12-16. See the [root support table](https://github.com/microsoft/omnichannel-chat-widget#chat-widget).

_**Known issue:**_ Chat SDK versions earlier than `1.11.6` can start duplicate conversations when `startChat()` is called again before the previous call is complete. Chat Widget `1.8.1` and earlier can use these versions. Upgrade the Chat SDK to `1.11.8` or later. See [Duplicate conversations with Chat SDK versions before 1.11.6](https://github.com/microsoft/omnichannel-chat-widget/blob/main/docs/KNOWN_ISSUE_CONCURRENT_STARTCHAT.md).

TypeScript consumers that imported the exported Web Chat middleware factories now receive Redux 5 `unknown` actions. Narrow with `isWebChatAction` before reading `type` or `payload`. Runtime behavior is unchanged.

## WebChat dependency constraint

The widget must use `botframework-webchat@4.18.1-hotfix.20260308.b15b405`.

Do not upgrade or replace this version. It contains a required product hotfix. The PR workflow rejects a different version.

This hotfix still declares these vulnerable transitive versions:

| Package | Hotfix version |
| --- | --- |
| `adaptivecards` | `3.0.2` |
| `markdown-it` | `13.0.2` |
| `linkify-it` | `4.0.1` |
| `@babel/runtime` | `7.14.8`, `7.15.4`, and `7.19.0` |
| `@babel/runtime-corejs3` | `7.20.13` |
| `sanitize-html` | `2.14.0` |
| `swiper` | `8.4.7` |
| `valibot` | `1.1.0` |
| `uuid` | `3.4.0`, `8.3.2`, and `9.0.1` |
| `deepmerge` (via `sanitize-html@2.14.0`) | `4.3.1` |
| `minimatch` (via the Speech SDK's `rimraf@3` → `glob@7`) | `3.1.5` |

The consumer audit permits only the reviewed advisories from this hotfix. It rejects each new advisory.

A new WebChat hotfix must preserve the product fix and update these dependencies.

## Example Usage

The basic example below takes in the ```<LiveChatWidget/>``` component along with the Chat SDK to create a customized Omnichannel chat widget.
> :warning: The Chat SDK has to be **_initialized_** before being passed in.

```js
import * as React from "react";

import { LiveChatWidget } from "@microsoft/omnichannel-chat-widget";
import { OmnichannelChatSDK } from "@microsoft/omnichannel-chat-sdk";
import ReactDOM from "react-dom";
//Below version numbers will help us to troubleshoot issues with specific package
import { version as chatSdkVersion } from "@microsoft/omnichannel-chat-sdk/package.json";
import { version as chatWidgetVersion } from "@microsoft/omnichannel-chat-widget/package.json";
import { version as chatComponentVersion } from "@microsoft/omnichannel-chat-components/package.json";

const render = async () => {
    const omnichannelConfig = {
        orgId: "00000000-0000-0000-0000-000000000000", // dummy config
        orgUrl: "https://www.org-url.com", // dummy config
        widgetId: "00000000-0000-0000-0000-000000000000" // dummy config
    };
    const chatSDK = new OmnichannelChatSDK(omnichannelConfig);
    await chatSDK.initialize(); // mandatory
    const chatConfig = await chatSDK.getLiveChatConfig();
    const liveChatWidgetProps = {
        styleProps: {
            generalStyles: {
                width: "700px",
                height: "800px"
            }
        },
        headerProps: {
            controlProps: {
                hideMinimizeButton: true
            }
        },
        chatSDK: chatSDK, // mandatory
        chatConfig: chatConfig // mandatory
    };

    ReactDOM.render(
        <LiveChatWidget {...liveChatWidgetProps}/>,
        document.getElementById("my-container")
    );
};

render();
```

A javascript sample widget can be found in this repo [here](https://github.com/microsoft/omnichannel-chat-widget/tree/main/chat-widget/samples/javascript-sample). To build it, do ```yarn build-sample``` or ```yarn build-sample:dev``` from chat-widget project root.

A typescript sample widget can be found [here](https://github.com/microsoft/omnichannel-chat-widget/tree/main/chat-widget/samples/typescript-sample). To build it, do ```yarn install``` then ```yarn build``` then ```yarn start``` from typescript sample project root. See [Create LiveChatWidget with Webpack5 and TypeScript](https://github.com/microsoft/omnichannel-chat-widget/blob/main/docs/BuildingUsingWebpack5.md) for additional typescript sample project resources.

```react-scripts``` has deprecated to build the sample project, please refer to vite building instructions: [BuildingUsingVite.md](https://github.com/microsoft/omnichannel-chat-widget/blob/main/docs/BuildingUsingVite.md)

## Bot authentication and the sign-in card

A bot that uses single sign-on (SSO) can send a sign-in (OAuth) card. The host page decides whether the widget shows the card. It passes a callback to the Omnichannel SDK method [`setBotAuthTokenProvider`](https://learn.microsoft.com/dynamics365/customer-service/develop/reference/methods/setbotauthtokenprovider), and the callback calls `callback({show: false})` for a customer who is already signed in.

When a sign-in card arrives, the widget asks the host for this result. It sends a request every `fetchBotAuthConfigRetryInterval` milliseconds (default `1000`), `fetchBotAuthConfigRetries` times (default `3`), and the first `show` value (`true` or `false`) in a reply ends the wait at once. The host answers each request with the result it has stored at that moment; it doesn't send a result on its own.

- **Default timing** (neither value set): after the last interval, the widget sends one final request and waits up to 100 milliseconds for its reply, so a result stored during the last interval is still read. The wait is about 3 seconds. If the host reports a registered `setBotAuthTokenProvider` callback (`functionIsSet: true`), the requests continue to about 6 seconds before the final request. This also applies when the flag first arrives in the reply to the 3-second final request: the widget keeps polling every second until the final request at about 6 seconds. The wait doesn't restart. A callback registered after the card arrived doesn't receive that card, so in that case the longer wait only delays the fallback.
- **Timing you set** (either value): the wait is at most `fetchBotAuthConfigRetries` × `fetchBotAuthConfigRetryInterval`, with no extension and no final request.

If no result arrives in that time, `fallbackShowSignInCard` decides what happens. An exchange that takes longer than the wait also ends in the fallback:

| `fallbackShowSignInCard` | Card when the host doesn't answer in time | Telemetry |
| --- | --- | --- |
| Not set (default) | Shown | `SetBotAuthProviderNotFound` (with the error) |
| `false` | Hidden | `SetBotAuthProviderNotFound` (with the fallback value), then `SetBotAuthProviderHideCard` |
| `true` | Shown | `SetBotAuthProviderNotFound` (with the fallback value), then `SetBotAuthProviderDisplayCard` |

Which value to use:

| Your setup | `fallbackShowSignInCard` |
| --- | --- |
| Your page signs the customer in, and your `setBotAuthTokenProvider` callback passes the token to the bot (bot SSO) | `false` |
| You want the card to show whenever the callback is late, and you want this logged as a decision | `true` |
| Customers sign in through the sign-in card itself | Leave it unset |

```js
const liveChatWidgetProps = {
    chatSDK: chatSDK, // mandatory
    chatConfig: chatConfig, // mandatory
    webChatContainerProps: {
        botAuthConfig: {
            fallbackShowSignInCard: false // hide the card if the host doesn't answer in time
        }
    }
};
```

If you use the live chat widget 2.0 script instead of this package, the function that the script's `data-customization-callback` attribute references must return a root props object that contains the setting, for example `{ webChatContainerProps: { botAuthConfig: { fallbackShowSignInCard: false } } }`. See [Develop a custom live chat widget](https://learn.microsoft.com/dynamics365/customer-service/develop/develop-live-chat-widget).

What the customer sees:

| Situation | Card |
| --- | --- |
| The host answers `callback({show: false})` in time | Hidden (`SetBotAuthProviderHideCard`) |
| The host answers `callback({show: true})` in time | Shown (`SetBotAuthProviderDisplayCard`) |
| The host doesn't answer in time (slow request, error, or no `callback(...)` call) | Depends on `fallbackShowSignInCard` (see the previous table) |
| The widget can't extract a sign-in ID from the card, or can't get a token exchange URL (from the card or from the Bot Framework token service) | Shown. The widget doesn't ask the host. |

Limitations:

- Without a registered callback, the widget waits about 3 seconds by default before it shows the card. That's about 1 second longer than before, because the earlier wait of about 2 seconds was a bug.
- The host's reply isn't tied to a specific card. Live chat widget 2.0 hosts that send `functionIsSet` clear their stored result when a new sign-in card arrives, but a late answer for the previous card can still answer the new one. Older hosts don't clear it, so a result stored for a previous card can answer a new card at once.
- Requests and replies travel over the widget's broadcast channel, so another tab with the same widget can also reply.

`fallbackShowSignInCard` changes only what happens when the host doesn't answer in time. It isn't a substitute for a working `setBotAuthTokenProvider` callback. If you set it to `false` and the callback fails for a customer who isn't signed in, that customer doesn't see the card and can't sign in.

**Troubleshooting: a signed-in customer sometimes sees the sign-in card.** The `setBotAuthTokenProvider` callback probably didn't answer in time. Look for `SetBotAuthProviderNotFound` in the widget telemetry. To fix it:

1. Call `callback(...)` on every code path of the function, including error paths. If the function throws, the widget gets no answer, waits until the wait ends, and then `fallbackShowSignInCard` decides.
1. Call `callback(...)` before the function returns, and return promptly. With the live chat widget 2.0 script, the widget gets the `callback(...)` value only when the function finishes: slow work after `callback(...)` delays the answer, and a `callback(...)` call made after the function returns (for example, from a promise that resolves later) is ignored, so the widget gets no answer. For a sign-in card that your page already completed, call `callback({show: false})` and return at once. Otherwise, complete the token exchange, call `callback(...)` with its result, and then return.
1. If the function is correct but can't finish in the total wait (about 3 seconds by default, or up to 6 seconds when the host reports a registered callback), increase `fetchBotAuthConfigRetries` or `fetchBotAuthConfigRetryInterval`. Setting either value turns off the 6-second extension and the final request, so the wait is at most `fetchBotAuthConfigRetries` × `fetchBotAuthConfigRetryInterval`.
1. If your function passes a token to the bot for every customer before the chat needs it (bot SSO works), set `fallbackShowSignInCard: false`. Signing the customer in to your page, or using authenticated chat, doesn't by itself sign the customer in to the bot.

For the host-side callback, see [Pass authentication token to bot during single sign-on in live chat](https://learn.microsoft.com/dynamics365/customer-service/develop/pass-auth-token-sso-live-chat).

## Components

For a detailed guide on how to customize each component with sample usages, please see our new [Developer Guide](https://github.com/microsoft/omnichannel-chat-widget/blob/main/docs/customizations/getstarted.md).

### Stateless UI Components

These are components that are included in the ```@microsoft/omnichannel-chat-components``` package.

| Component |  Usage | Interface |
| ----- | -------- | ----- |
| CallingContainerPane | The container for voice and video feature in the chat widget | [ICallingContainerProps](https://github.com/microsoft/omnichannel-chat-widget/blob/main/chat-components/src/components/callingcontainer/interfaces/ICallingContainerProps.ts) |
| ChatButton | The button that appears on the user's portal that is designed to be the entry point for the user to initate chat | [IChatButtonProps](https://github.com/microsoft/omnichannel-chat-widget/blob/main/chat-components/src/components/chatbutton/interfaces/IChatButtonProps.ts) |
| CommandButton | A customizable button component that can be injected to the header and/or footer | [ICommandButtonProps](https://github.com/microsoft/omnichannel-chat-widget/blob/main/chat-components/src/components/common/interfaces/ICommandButtonProps.ts)|
| ConfirmationPane | The default pane used when the Header close button is launched | [IConfirmationPaneProps](https://github.com/microsoft/omnichannel-chat-widget/blob/main/chat-components/src/components/confirmationpane/interfaces/IConfirmationPaneProps.ts) |
| Footer | The bottom container of the chat containing the download transcript, notification sound and email transcript buttons by default. | [IFooterProps](https://github.com/microsoft/omnichannel-chat-widget/blob/main/chat-components/src/components/footer/interfaces/IFooterProps.ts) |
| Header | The top container of the chat containing the default minimize, close and title of the chat widget | [IHeaderProps](https://github.com/microsoft/omnichannel-chat-widget/blob/main/chat-components/src/components/header/interfaces/IHeaderProps.ts) |
| InputValidationPane | A pop-up input pane with validation. In the default widget this is used as part of [EmailTranscriptPane](https://github.com/microsoft/omnichannel-chat-widget/blob/main/chat-widget/src/components/emailtranscriptpanestateful/interfaces/IEmailTranscriptPaneProps.ts) | [IInputValidationPaneProps](https://github.com/microsoft/omnichannel-chat-widget/blob/main/chat-components/src/components/inputvalidationpane/interfaces/IInputValidationPaneProps.ts) |
| LoadingPane | The default pane used after the chat button is clicked and before the chat loads completely | [ILoadingPaneProps](https://github.com/microsoft/omnichannel-chat-widget/blob/main/chat-components/src/components/loadingpane/interfaces/ILoadingPaneProps.ts) |
| OutOfOfficeHoursPane | The pane that is displayed when the chat is outside of operating hours set on admin side | [IOOOHPaneProps](https://github.com/microsoft/omnichannel-chat-widget/blob/main/chat-components/src/components/outofofficehourspane/interfaces/IOOOHPaneProps.ts) |
| PostChatSurveyPane | The pane that holds the [Customer Voice](https://dynamics.microsoft.com/en-us/customer-voice/overview/) survey which would be used by the customer to input their chat experience, provide user ratings etc. It uses an IFrame to render the survey URL fetched from `getPostChatSurveyContext` call from [OmniChannel ChatSDK](https://github.com/microsoft/omnichannel-chat-sdk#get-postchat-survey). | [IPostChatSurveyPaneProps](https://github.com/microsoft/omnichannel-chat-widget/blob/main/chat-components/src/components/postchatsurveypane/interfaces/IPostChatSurveyPaneProps.ts) |
| PreChatSurveyPane | The pane that holds the form which would be used by the customer to input helpful information for using the Support Chat before starting up the Chat Process. Makes use of [AdaptiveCards](https://adaptivecards.io/) | [IPreChatSurveyPaneProps](https://github.com/microsoft/omnichannel-chat-widget/blob/main/chat-components/src/components/prechatsurveypane/interfaces/IPreChatSurveyPaneProps.ts) |
| ProactiveChatSurveyPane | A pane that holds more information than a normal chat button and can be configured to proactively pop up | [IProactiveChatPaneProps](https://github.com/microsoft/omnichannel-chat-widget/blob/main/chat-components/src/components/proactivechatpane/interfaces/IProactiveChatPaneProps.ts) |
| ReconnectChatPane | The pane that shows up when the customer is re-connecting to the chat to add additional conversation | [IReconnectChatPaneProps](https://github.com/microsoft/omnichannel-chat-widget/blob/main/chat-components/src/components/reconnectchatpane/interfaces/IReconnectChatPaneProps.ts) |

> :warning: Because the components extend Microsoft's [Fluent UI](https://developer.microsoft.com/en-us/fluentui#/) components, the base interface for all the ```styleProps``` in the above table is [IStyle](https://github.com/microsoft/fluentui/blob/master/packages/merge-styles/src/IStyle.ts), which extends the [IRawStyleBase](https://github.com/microsoft/fluentui/blob/master/packages/merge-styles/src/IRawStyleBase.ts#L280) interface, which is the most useful reference.

### Stateful Components

| Component | Default Usage | Interface |
| ----- | -------- | ----- |
| WebChatContainer | The default wrapper around BotFramework's [WebChat](https://github.com/microsoft/BotFramework-WebChat), which is the message container we are using | [IWebChatContainerStatefulProps](https://github.com/microsoft/omnichannel-chat-widget/blob/main/chat-widget/src/components/webchatcontainerstateful/interfaces/IWebChatContainerStatefulProps.ts) |
| LiveChatWidget | The default widget that stitches the UI components with Chat SDK | [ILiveChatWidgetProps](https://github.com/microsoft/omnichannel-chat-widget/blob/main/chat-widget/src/components/livechatwidget/interfaces/ILiveChatWidgetProps.ts) |
| PostChatLoadingPane | The default loading pane used after the chat is ended and before the post chat pane loads completely | [ILoadingPaneProps](https://github.com/microsoft/omnichannel-chat-widget/blob/main/chat-components/src/components/loadingpane/interfaces/ILoadingPaneProps.ts) |

Some of the interfaces listed in the Stateless table have Stateful counterparts defined in the ```@microsoft/omnichannel-chat-widget``` package. For example, [IConfirmationPaneStatefulProps](https://github.com/microsoft/omnichannel-chat-widget/blob/main/chat-widget/src/components/confirmationpanestateful/interfaces/IConfirmationPaneStatefulProps.ts) extends [IConfirmationPaneProps](https://github.com/microsoft/omnichannel-chat-widget/blob/main/chat-components/src/components/confirmationpane/interfaces/IConfirmationPaneProps.ts) with additional attributes that only makes sense in the stateful context.

### Custom Components

There are two ways to custom the components provided in the library - 1) Replacing components using ComponentOverrides, and 2) Adding custom components in header and footer.

#### ComponentOverrides

Most sub-components and the default panes provided can be overriden. Components have "componentOverrides" as part of props interface, which consists of ReactNodes or strings for each part of the component. For example, the "ProactiveChatPane" component has a close button, and the close button can be overriden by creating a custom react node and setting it to the "closeButton" attribute of "componentOverrides" interface that is part of the props.

```js
const customButton = (
    <button style={{
        background: "green",
        height: "80px",
        margin: "30px 15px 0 0",
        padding: "10px",
        width: "160px"
    }}>
        This is a custom button
    </button>
);

const liveChatWidgetProps = {
    proactiveChatPaneProps: {
        componentOverrides: {
            closeButton: customButton
        };
    };
}
```

#### Custom Components in Header and Footer

Header's and Footer's child components consist of three parts:

1. "leftGroup" - adding child components at the left of the Header/Footer
1. "middleGroup" - adding child components in the middle of the Header/Footer
1. "rightGroup" - adding child components at the right of the Header/Footer

By default Header has the header icon and title on the left and minimize and close buttons on the right, and Footer has Download Transcript and Email Transcript buttons on the left and audio notification button on the right. These components can be overriden with [ComponentOverrides](#componentoverrides). In addition, other custom child components can be added to both Header and Footer by creating custom react nodes and adding them to attributes "leftGroup", "middleGroup" or "rightGroup" of "controlProps".

```js
const buttonStyleProps: IButtonStyles = {
    root: {
        color: "blue",
        height: 25,
        width: 25,
    }
};

const calendarIcon: IIconProps = { iconName: "Calendar" };
const calendarIconButton = <IconButton
    key="calendarIconButton"
    iconProps={calendarIcon}
    styles={buttonStyleProps}
    title="Calendar">
</IconButton>;

const emojiIcon: IIconProps = { iconName: "Emoji2" };
const emojiIconButton = <IconButton
    key="emojiIconButton"
    iconProps={emojiIcon}
    styles={buttonStyleProps}
    title="Sentiment">
</IconButton>;

const uploadIcon: IIconProps = { iconName: "Upload" };
const uploadIconButton = <IconButton
    key="uploadIconButton"
    iconProps={uploadIcon}
    styles={buttonStyleProps}
    title="Upload">
</IconButton>;

const customizedFooterProp: IFooterProps = {
    controlProps: {
        leftGroup: { children: [uploadIconButton] },
        middleGroup: { children: [calendarIconButton] },
        rightGroup: { children: [emojiIconButton] }
    }
};
```

> :pushpin: Note that [WebChat hooks](https://github.com/microsoft/BotFramework-WebChat/blob/main/docs/HOOKS.md) can also be used in any custom components.

#### Bidirectional Custom Events

- Sending events from a hosting web page to bots/agents
  - Register a function to post event

        ```js
        //define sendCustomEvent function
        const sendCustomEvent = (payload) => {
            const customEvent = {
                eventName: "sendCustomEvent",
                payload
            };
            BroadcastService.postMessage(customEvent);
        };

        //attach the sendCustomEvent function to window object
        window["sendCustomEvent"] = sendCustomEvent;

        //invoke the sendCustomEvent function with some customized payload
        window.sendCustomEvent({
            customEventName: "TestEvent",
            customEventValue: {
                boolVar: true,
                displayableVar: {
                    isDisplayable: true,
                    value: "From C2: "+ new Date().toISOString()
                },
                numberVar: -10.5,
                stringVar: "Hello from C2 str: " + new Date().toISOString()
            }
        })
        ```

  - Receiving events from bots/agents

        ```js
        //define setOnCustomEvent function
        const setOnCustomEvent = (callback) => {
            BroadcastService.getMessageByEventName("onCustomEvent").subscribe((event) => {
                if (event && typeof callback === "function") {
                    callback(event);
                }
            });
        };

        //set callback function
        setOnCustomEvent((event) => console.log(event));
        ```

#### Trigger initiateEndChat event

Customer can trigger the initiateEndChat event via BroadcastService to end a chat session.
When needed, the payload below could be triggered:

```js
const endChatEvent = {
    eventName: "InitiateEndChat",
    payload: {
        skipSessionCloseForPersistentChat: true
    } //optional payload
};
BroadcastService.postMessage(endChatEvent);
```

The payload of the event is optional, only needed when force closing of a persistent chat session is not required.
When chat widget receives the event without any payload, it will:

1. set the widget to closed state, the widget panel will be minimized. Post chat survey will not be displayed.
2. trigger a sessionclose service network request to OmniChannel services.

If skipSessionCloseForPersistentChat is set to true. The session close network request will not be triggered, instead, if postChat survey is available, post chat survey will be displayed.

After successfully processed initiateEndChat event. The CloseChat event is broadcasted.

```js
BroadcastService.getMessageByEventName("CloseChat").subscribe(async (msg) => {
    console.log("close chat received: ", msg);
    //more actions to unmount component and resources
})
```

## See Also

[Customizations Dev Guide](https://github.com/microsoft/omnichannel-chat-widget/blob/main/docs/customizations/getstarted.md)\
[Telemetry](https://github.com/microsoft/omnichannel-chat-widget/blob/main/docs/Telemetry.md)\
[Create LiveChatWidget with Webpack5 and TypeScript](https://github.com/microsoft/omnichannel-chat-widget/blob/main/docs/BuildingUsingWebpack5.md)\
[Omnichannel Features](https://github.com/microsoft/omnichannel-chat-widget/blob/main/docs/Features.md)\
[How to Add Visual Regression Tests](https://github.com/microsoft/omnichannel-chat-widget/blob/main/docs/VisualRegressionTestingGuide.md)\
[Accessibility Tooling](https://github.com/microsoft/omnichannel-chat-widget/blob/main/docs/accessibility/README.md)\
[Security](https://github.com/microsoft/omnichannel-chat-widget/blob/main/SECURITY.md)\
[Third Party Cookie Support](https://github.com/microsoft/omnichannel-chat-widget/blob/main/docs/Tpc.md)\
[Storybook](https://microsoft.github.io/omnichannel-chat-widget/docs/storybook/)
