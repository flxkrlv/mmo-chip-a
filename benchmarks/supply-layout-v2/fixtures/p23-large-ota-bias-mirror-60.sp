* Large three-stage OTA with 18-output bias mirror bank
.model nch nmos level=1 vto=0.7 kp=120u lambda=0.02
.model pch pmos level=1 vto=-0.7 kp=40u lambda=0.02
.model npn npn level=1 bf=100 is=1e-14
.model pnp pnp level=1 bf=80 is=1e-14
.model dmod d is=1e-14 n=1
V1 VDD 0 5
V2 inp 0 2.5
V3 inn 0 2.5
V4 vbiasn 0 1.0
V5 vbiasp 0 4.0
V6 vbias2 0 3.2
M0 tail vbiasn 0 0 nch w=80u l=1u
M1 n1 inp tail 0 nch w=80u l=1u
M2 n2 inn tail 0 nch w=80u l=1u
M3 n1 n1 VDD VDD pch w=40u l=1u
M4 n2 n1 VDD VDD pch w=40u l=1u
M5 out n2 0 0 nch w=80u l=1u
M6 out vbias2 VDD VDD pch w=80u l=1u
Mz n2 nz 0 0 nch w=40u l=1u
Rz out nz 200
Cz nz n2 1p
Mmir nref nref VDD VDD pch w=40u l=1u
Vref iref 0 3.0
Rref VDD iref 20k
Mdiode iref iref 0 0 nch w=40u l=1u
Mb0 b0 vbiasp VDD VDD pch w=40u l=1u
Rb0 b0 0 25k
Mb1 b1 vbiasp VDD VDD pch w=40u l=1u
Rb1 b1 0 25k
Mb2 b2 vbiasp VDD VDD pch w=40u l=1u
Rb2 b2 0 25k
Mb3 b3 vbiasp VDD VDD pch w=40u l=1u
Rb3 b3 0 25k
Mb4 b4 vbiasp VDD VDD pch w=40u l=1u
Rb4 b4 0 25k
Mb5 b5 vbiasp VDD VDD pch w=40u l=1u
Rb5 b5 0 25k
Mb6 b6 vbiasp VDD VDD pch w=40u l=1u
Rb6 b6 0 25k
Mb7 b7 vbiasp VDD VDD pch w=40u l=1u
Rb7 b7 0 25k
Mb8 b8 vbiasp VDD VDD pch w=40u l=1u
Rb8 b8 0 25k
Mb9 b9 vbiasp VDD VDD pch w=40u l=1u
Rb9 b9 0 25k
Mb10 b10 vbiasp VDD VDD pch w=40u l=1u
Rb10 b10 0 25k
Mb11 b11 vbiasp VDD VDD pch w=40u l=1u
Rb11 b11 0 25k
Mb12 b12 vbiasp VDD VDD pch w=40u l=1u
Rb12 b12 0 25k
Mb13 b13 vbiasp VDD VDD pch w=40u l=1u
Rb13 b13 0 25k
Mb14 b14 vbiasp VDD VDD pch w=40u l=1u
Rb14 b14 0 25k
Mb15 b15 vbiasp VDD VDD pch w=40u l=1u
Rb15 b15 0 25k
Mb16 b16 vbiasp VDD VDD pch w=40u l=1u
Rb16 b16 0 25k
Mb17 b17 vbiasp VDD VDD pch w=40u l=1u
Rb17 b17 0 25k
Maux0 aux0 vbiasn 0 0 nch w=20u l=2u
Raux0 VDD aux0 50k
Maux1 aux1 vbiasn 0 0 nch w=20u l=2u
Raux1 VDD aux1 50k
Maux2 aux2 vbiasn 0 0 nch w=20u l=2u
Raux2 VDD aux2 50k
Maux3 aux3 vbiasn 0 0 nch w=20u l=2u
Raux3 VDD aux3 50k
Maux4 aux4 vbiasn 0 0 nch w=20u l=2u
Raux4 VDD aux4 50k
Maux5 aux5 vbiasn 0 0 nch w=20u l=2u
Raux5 VDD aux5 50k
Maux6 aux6 vbiasn 0 0 nch w=20u l=2u
Raux6 VDD aux6 50k
Maux7 aux7 vbiasn 0 0 nch w=20u l=2u
Raux7 VDD aux7 50k
.op
.end
