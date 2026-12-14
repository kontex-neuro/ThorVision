#pragma once

#include "../ExtensionClient.h"
#include "GatewayServer.h"

// GatewayDevice over the app's ExtensionClient (used in main.cc).
class ExtensionClientDevice : public GatewayDevice
{
public:
    explicit ExtensionClientDevice(const ExtensionClient &client) : _client(client) {}

    QString base_url() const override { return _client.extensions_url(); }
    QStringList camera_ids() const override { return _client.camera_ids(); }
    bool connected() const override { return _client.connected(); }
    bool busy() const override { return _client.busy(); }

private:
    const ExtensionClient &_client;
};
