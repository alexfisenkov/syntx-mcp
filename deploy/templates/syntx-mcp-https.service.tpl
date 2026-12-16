[Unit]
Description=Private owner SYNTX MCP HTTPS upstream
After=network-online.target
Wants=network-online.target
# A short failure burst (e.g. a mass restart after package upgrades) must not lock the upstream:
# restart delay backs off (see below), and only 10 failed starts within 2 h (about an hour of
# backoff) leave the unit "failed", so a persistent fault still becomes visible to monitoring.
StartLimitIntervalSec=2h
StartLimitBurst=10

[Service]
Type=simple
User=@@USER@@
Group=@@USER@@
WorkingDirectory=@@RELEASE_PATH@@
Environment=@@CONFIG_ENV_QUOTED@@
ExecStart=@@NODE_QUOTED@@ @@ENTRY_QUOTED@@ serve
UMask=0077
StateDirectory=@@USER@@
StateDirectoryMode=0700
ReadWritePaths=@@STATE_PATH@@
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
NoNewPrivileges=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
LockPersonality=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
MemoryMax=3G
CPUQuota=100%
TasksMax=128
LimitNOFILE=1024
TimeoutStartSec=60
TimeoutStopSec=960
KillMode=mixed
KillSignal=SIGTERM
# Restart never dispatches/replays work; process-local circuit/reference/recovery context is lost.
Restart=on-failure
# Backoff 10 s -> 15 min over 8 steps (systemd >= 254). Each failed start still passes through
# "failed", so OnFailure= hooks keep firing (RestartMode=normal).
RestartSec=10
RestartSteps=8
RestartMaxDelaySec=15min
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
