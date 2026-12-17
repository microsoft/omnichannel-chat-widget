/* eslint-disable @typescript-eslint/no-explicit-any */
import { BotAuthActivitySubscriber } from "./ActivitySubscriber/BotAuthActivitySubscriber";
import { createAdapter } from "./createAdapter";

jest.mock("./ActivitySubscriber/BotAuthActivitySubscriber", () => ({
    BotAuthActivitySubscriber: jest.fn()
}));
jest.mock("./ChatAdapterShim", () => ({
    ChatAdapterShim: jest.fn().mockImplementation((chatAdapter: any) => ({ chatAdapter, addSubscriber: jest.fn() }))
}));
jest.mock("../../webchatcontainerstateful/common/mockchatsdk", () => ({
    MockChatSDK: class MockChatSDK {}
}));

const facadeChatSDK = (chatSDK: any = {}) => ({
    createChatAdapter: jest.fn().mockResolvedValue({}),
    getChatSDK: () => chatSDK
}) as any;

const createWithBotAuthConfig = (botAuthConfig?: any) => createAdapter(facadeChatSDK(), { webChatContainerProps: { botAuthConfig } } as any);

describe("createAdapter bot auth timing", () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    // The subscriber's default timing (final request and provider-flag extension) applies only when these are undefined.
    it.each([
        ["no props", () => createAdapter(facadeChatSDK())],
        ["no botAuthConfig", () => createWithBotAuthConfig(undefined)],
        ["an empty botAuthConfig", () => createWithBotAuthConfig({})]
    ])("passes unset timing as undefined with %s", async (_, create) => {
        await create();

        expect(BotAuthActivitySubscriber).toHaveBeenCalledTimes(1);
        expect(BotAuthActivitySubscriber).toHaveBeenCalledWith({
            fetchBotAuthConfigRetries: undefined,
            fetchBotAuthConfigRetryInterval: undefined,
            fallbackShowSignInCard: undefined
        });
    });

    it.each([
        [{ fetchBotAuthConfigRetries: 5 }, { fetchBotAuthConfigRetries: 5, fetchBotAuthConfigRetryInterval: undefined, fallbackShowSignInCard: undefined }],
        [{ fetchBotAuthConfigRetryInterval: 2000 }, { fetchBotAuthConfigRetries: undefined, fetchBotAuthConfigRetryInterval: 2000, fallbackShowSignInCard: undefined }],
        [
            { fetchBotAuthConfigRetries: 3, fetchBotAuthConfigRetryInterval: 1000, fallbackShowSignInCard: false },
            { fetchBotAuthConfigRetries: 3, fetchBotAuthConfigRetryInterval: 1000, fallbackShowSignInCard: false }
        ]
    ])("passes explicit timing %j through unchanged", async (botAuthConfig, expected) => {
        await createWithBotAuthConfig(botAuthConfig);

        expect(BotAuthActivitySubscriber).toHaveBeenCalledWith(expected);
    });
});
