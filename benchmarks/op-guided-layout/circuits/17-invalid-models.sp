* 17 - Intentionally invalid model definitions
* The model card has an unsupported level and non-numeric parameters.
.model broken nmos level=notalevel vto=notanumber kp=notakp
V1 vdd 0 5
M1 out vdd 0 0 broken w=10u l=1u
R1 vdd out 10k
.op
.end
