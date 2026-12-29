import "@testing-library/jest-dom/extend-expect";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { BroadcastServiceInitialize } from "../../services/BroadcastService";
import ChatButton from "./ChatButton";
import { IChatButtonProps } from "./interfaces/IChatButtonProps";
import React from "react";
import { Texts } from "../../common/Constants";
import { defaultChatButtonControlProps } from "./common/defaultProps/defaultChatButtonControlProps";
import { defaultChatButtonProps } from "./common/defaultProps/defaultChatButtonProps";
import { defaultChatButtonStyleProps } from "./common/defaultStyles/defaultChatButtonStyleProps";

beforeAll(() => {
    BroadcastServiceInitialize("testChannel");
});

describe("Chat Button component", () => {

    afterEach(() => {
        cleanup();
        jest.resetAllMocks();
    });

        it("renders chat button", () => {
            const {container} = render(<ChatButton {...defaultChatButtonProps} />);
            expect(container.childElementCount).toBe(1);
        });

        it.each(["title", "subtitle"])("reveals an overflowing %s on hover and keyboard focus without changing the button name", (field) => {
            const titleText = "International account support";
            const subtitleText = "Available every weekday";
            const onClick = jest.fn();
            render(<ChatButton controlProps={{ titleText, subtitleText, onClick }} />);
            const button = screen.getByRole("button", { name: `${titleText} ${subtitleText}` });
            const text = field === "title" ? titleText : subtitleText;
            const label = screen.getByText(text);
            Object.defineProperties(label, { clientWidth: { value: 105 }, scrollWidth: { value: 160 } });

            fireEvent.mouseEnter(button);
            const fullText = screen.getAllByText(text)[1];
            expect(fullText).toBeVisible();
            expect(fullText.closest("[aria-hidden=true]")).not.toBeNull();
            fireEvent.click(fullText);
            expect(onClick).toHaveBeenCalledTimes(1);
            button.scrollTop = 80;
            fireEvent.mouseLeave(button);
            expect(screen.getAllByText(text)).toHaveLength(1);

            fireEvent.focus(button);
            expect(button.scrollTop).toBe(0);
            expect(screen.getAllByText(text)[1]).toBeVisible();
            expect(button).toHaveAccessibleName(`${titleText} ${subtitleText}`);
            fireEvent.keyDown(button, { key: "Escape", code: "Escape" });
            expect(screen.getAllByText(text)).toHaveLength(1);
            expect(onClick).toHaveBeenCalledTimes(1);
        });

        it("keeps fitting labels and hidden text out of the full text view", () => {
            render(<ChatButton controlProps={{ titleText: "Chat", hideChatSubtitle: true, subtitleText: "Hidden" }} />);
            const button = screen.getByRole("button", { name: "Chat" });
            const label = screen.getByText("Chat");
            Object.defineProperties(label, { clientWidth: { value: 105 }, scrollWidth: { value: 105, configurable: true } });
            fireEvent.mouseEnter(button);
            expect(screen.getAllByText("Chat")).toHaveLength(1);
            fireEvent.mouseLeave(button);
            Object.defineProperty(label, "scrollWidth", { value: 110 });
            fireEvent.focus(button);
            expect(screen.getAllByText("Chat")).toHaveLength(2);
            expect(screen.queryByText("Hidden")).not.toBeInTheDocument();
            fireEvent.blur(button);
            expect(screen.getAllByText("Chat")).toHaveLength(1);
        });

        it("hide text", () => {
            const chatButtonPropsHide: IChatButtonProps = {
                ...defaultChatButtonProps,
                controlProps: {
                    ...defaultChatButtonProps.controlProps,
                    hideChatTextContainer: true
                }
            };
            render(<ChatButton {...chatButtonPropsHide} />);

            try {
                screen.getByText(Texts.ChatButtonTitle);
                fail("Title should not be in the document");
                // eslint-disable-next-line no-empty
            } catch (ex) {
            }

            try {
                screen.getByText(Texts.ChatButtonSubtitle);
                fail("Subtitle should not be in the document");
                // eslint-disable-next-line no-empty
            } catch (ex) {
            }
        });

        it("show notification bubble", () => {
            const chatButtonPropsShow: IChatButtonProps = {
                //...defaultChatButtonProps,
                controlProps: {
                    ...defaultChatButtonControlProps,
                    hideNotificationBubble: false
                }
                ,
                styleProps: {
                    ...defaultChatButtonStyleProps
                }
            };
            render(<ChatButton {...chatButtonPropsShow} />);

            try {
                screen.getByText("0");
                fail("Notification Bubble should not be in the document");
                // eslint-disable-next-line no-empty
            } catch (ex) {
            }
        });

        it("show notification bubble with unread Messages", () => {
            const chatButtonPropsShow: IChatButtonProps = {
                //...defaultChatButtonProps,
                controlProps: {
                    ...defaultChatButtonControlProps,
                    hideNotificationBubble: false,
                    unreadMessageCount: "10"
                }
                ,
                styleProps: {
                    ...defaultChatButtonStyleProps
                }
            };
            render(<ChatButton {...chatButtonPropsShow} />);

            try {
                screen.getByText("10");
                // eslint-disable-next-line no-empty
            } catch (ex) {
                fail("Notification Bubble should be in the document");
            }
        });

        it("chat button key down", async () => {
            render(<ChatButton {...defaultChatButtonProps} />);
            const handleKeyDown = jest.fn();
            const startChatButton =  await screen.findByRole("button");
            startChatButton.onkeydown = handleKeyDown;
            fireEvent.keyDown(startChatButton);
            expect(handleKeyDown).toHaveBeenCalledTimes(1);
        });

        it("chat button click", async () => {
            render(<ChatButton {...defaultChatButtonProps} />);
            const handleClick = jest.fn();
            const startChatButton = await screen.findByRole("button");
            startChatButton.onclick = handleClick;
            fireEvent.click(startChatButton);
            expect(handleClick).toHaveBeenCalledTimes(1);
        });
});