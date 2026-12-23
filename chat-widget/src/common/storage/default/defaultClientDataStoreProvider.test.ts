import { StorageType } from "../../Constants";
import { defaultClientDataStoreProvider } from "./defaultClientDataStoreProvider";

describe("defaultClientDataStoreProvider.getData", () => {
    const key = "saved-chat";

    afterEach(() => {
        sessionStorage.removeItem(key);
        localStorage.removeItem(key);
    });

    it.each(["sessionStorage", "localStorage"] as const)("removes an expired chat only from %s", (name) => {
        const other = name === "sessionStorage" ? localStorage : sessionStorage;
        const valid = JSON.stringify({ data: "active chat", expiry: Date.now() + 60000 });
        window[name].setItem(key, JSON.stringify({ data: "expired chat", expiry: Date.now() - 1 }));
        other.setItem(key, valid);

        expect(defaultClientDataStoreProvider(1, StorageType[name]).getData(key)).toBeNull();
        expect(other.getItem(key)).toBe(valid);
        expect(window[name].getItem(key)).toBeNull();
    });
});
