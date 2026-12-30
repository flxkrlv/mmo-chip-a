* Dual-domain OTA pair
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
.model npn npn level=1 bf=100 is=1e-14
.model pnp pnp level=1 bf=80 is=1e-14
.model dmod d is=1e-14 n=1
Vg1 AGND 0 0
Vg2 DGND 0 0
V1 AVDD AGND 3.3
V5 DVDD DGND 3.3
VAn inpA AGND 1.65
VAp innA AGND 1.65
VAb vbiasA AGND 0.8
MA0 tailA vbiasA AGND AGND nch w=80u l=1u
MA1 d1A inpA tailA AGND nch w=80u l=1u
MA2 d2A innA tailA AGND nch w=80u l=1u
MA3 d1A d1A AVDD AVDD pch w=40u l=1u
MA4 d2A d1A AVDD AVDD pch w=40u l=1u
MA5 outA d2A AGND AGND nch w=80u l=1u
MA6 outA vbiasA AVDD AVDD pch w=80u l=1u
RzA outA nzA 200
CzA nzA d2A 1p
VDn inpD DGND 1.65
VDp innD DGND 1.65
VDb vbiasD DGND 0.8
MD0 tailD vbiasD DGND DGND nch w=80u l=1u
MD1 d1D inpD tailD DGND nch w=80u l=1u
MD2 d2D innD tailD DGND nch w=80u l=1u
MD3 d1D d1D DVDD DVDD pch w=40u l=1u
MD4 d2D d1D DVDD DVDD pch w=40u l=1u
MD5 outD d2D DGND DGND nch w=80u l=1u
MD6 outD vbiasD DVDD DVDD pch w=80u l=1u
RzD outD nzD 200
CzD nzD d2D 1p
MAb0 ma0 vbiasA AVDD AVDD pch w=40u l=1u
RAb0 ma0 AGND 50k
MDb0 md0 vbiasD DVDD DVDD pch w=40u l=1u
RDb0 md0 DGND 50k
MAb1 ma1 vbiasA AVDD AVDD pch w=40u l=1u
RAb1 ma1 AGND 50k
MDb1 md1 vbiasD DVDD DVDD pch w=40u l=1u
RDb1 md1 DGND 50k
MAb2 ma2 vbiasA AVDD AVDD pch w=40u l=1u
RAb2 ma2 AGND 50k
MDb2 md2 vbiasD DVDD DVDD pch w=40u l=1u
RDb2 md2 DGND 50k
MAb3 ma3 vbiasA AVDD AVDD pch w=40u l=1u
RAb3 ma3 AGND 50k
MDb3 md3 vbiasD DVDD DVDD pch w=40u l=1u
RDb3 md3 DGND 50k
MAb4 ma4 vbiasA AVDD AVDD pch w=40u l=1u
RAb4 ma4 AGND 50k
MDb4 md4 vbiasD DVDD DVDD pch w=40u l=1u
RDb4 md4 DGND 50k
MAb5 ma5 vbiasA AVDD AVDD pch w=40u l=1u
RAb5 ma5 AGND 50k
MDb5 md5 vbiasD DVDD DVDD pch w=40u l=1u
RDb5 md5 DGND 50k
MAb6 ma6 vbiasA AVDD AVDD pch w=40u l=1u
RAb6 ma6 AGND 50k
MDb6 md6 vbiasD DVDD DVDD pch w=40u l=1u
RDb6 md6 DGND 50k
MAb7 ma7 vbiasA AVDD AVDD pch w=40u l=1u
RAb7 ma7 AGND 50k
MDb7 md7 vbiasD DVDD DVDD pch w=40u l=1u
RDb7 md7 DGND 50k
.op
.end
