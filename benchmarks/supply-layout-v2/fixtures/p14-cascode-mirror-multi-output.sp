* Cascode current mirror with four outputs
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
.model npn npn level=1 bf=100 is=1e-14
.model pnp pnp level=1 bf=80 is=1e-14
.model dmod d is=1e-14 n=1
V1 VDD 0 5
Vref iref 0 2.5
Rref VDD iref 20k
Vbias vbias 0 1.2
RAM1 VDD AM1 10k
RAM2 VDD AM2 10k
RAM3 VDD AM3 10k
RAM4 VDD AM4 10k
M1 iref iref 0 0 nch w=40u l=1u
M2 iref vbias n1 0 nch w=40u l=1u
M5 n1 iref 0 0 nch w=40u l=1u
M6 AM1 vbias n2 0 nch w=40u l=1u
M7 AM2 vbias n3 0 nch w=40u l=1u
M8 AM3 vbias n4 0 nch w=40u l=1u
M9 AM4 vbias n5 0 nch w=40u l=1u
M10 n2 iref 0 0 nch w=40u l=1u
M11 n3 iref 0 0 nch w=40u l=1u
M12 n4 iref 0 0 nch w=40u l=1u
M13 n5 iref 0 0 nch w=40u l=1u
.op
.end
