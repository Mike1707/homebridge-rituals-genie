import {CharacteristicValue, PlatformAccessory, Service} from 'homebridge';
import {RitualsGeniePlatform} from './platform';

export class FanAccessory {
    private readonly service: Service;
    private readonly information: Service;

    constructor(private readonly platform: RitualsGeniePlatform, accessory: PlatformAccessory) {
        const {Service, Characteristic} = platform;
        this.information = accessory.getService(Service.AccessoryInformation)!
            .setCharacteristic(Characteristic.Manufacturer, 'Rituals')
            .setCharacteristic(Characteristic.Model, 'Perfume Genie');
        this.service = accessory.getService(Service.Fan) || accessory.addService(Service.Fan);
        this.service.setCharacteristic(Characteristic.Name, accessory.context.displayName);
        this.service.getCharacteristic(Characteristic.On)
            .onSet(value => platform.setAttribute('fanc', value ? '1' : '0'))
            .onGet(() => this.getOn());
        this.service.getCharacteristic(Characteristic.RotationSpeed)
            .setProps({minStep: 33, minValue: 0, maxValue: 99, validValues: [0, 33, 66, 99]})
            .onSet(value => this.setFanSpeed(value))
            .onGet(() => this.getFanSpeed());
        this.update();
    }

    getOn(): boolean {
        const hub = this.platform.hub;
        const on = String(hub?.attributeValues?.fanc);
        if (!hub || hub.status === 0 || (on !== '0' && on !== '1')) {
            throw this.platform.unavailable();
        }
        return on === '1';
    }

    private setFanSpeed(value: CharacteristicValue) {
        const speed = Math.max(1, Math.ceil(Number(value) / 33));
        return this.platform.setAttribute('speedc', String(speed));
    }

    private getFanSpeed(): number {
        if (!this.getOn()) {
            return 0;
        }
        const speed = Number(this.platform.hub?.attributeValues?.speedc);
        if (![1, 2, 3].includes(speed)) {
            throw this.platform.unavailable();
        }
        return speed * 33;
    }

    update() {
        const {hub, Characteristic} = this.platform;
        if (hub) {
            this.information.updateCharacteristic(Characteristic.SerialNumber, hub.hublot);
            if (hub.firmwareInfo?.currentFirmware) {
                this.information.updateCharacteristic(Characteristic.FirmwareRevision, hub.firmwareInfo.currentFirmware);
            }
        }
        // Subscribers also need changes made from the Rituals app or a schedule.
        for (const characteristic of [Characteristic.On, Characteristic.RotationSpeed]) {
            try {
                const value = characteristic === Characteristic.On ? this.getOn() : this.getFanSpeed();
                this.service.updateCharacteristic(characteristic, value);
            } catch (error) {
                this.service.getCharacteristic(characteristic).updateValue(error as Error);
            }
        }
    }
}
