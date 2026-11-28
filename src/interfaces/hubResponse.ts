export interface Hub {
    hash: string;
    hublot: string;
    status?: number;
    firmwareInfo?: { currentFirmware?: string };
    attributeValues?: {
        fanc?: string | number;
        speedc?: string | number;
    };
}
