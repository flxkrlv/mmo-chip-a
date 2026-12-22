# Independent GDSII acceptance checks with KLayout's stream reader:
# strmrun -v dir=/path/to/generated/fixtures testdata/gdsii/check.rb
include RBA

def verify(condition, message)
  raise message unless condition
end

def layout_at(name)
  layout = Layout.new
  layout.read(File.join($dir, name + ".gds"))
  verify((layout.dbu - 0.001).abs < 1e-12, "#{name}: wrong DBU")
  verify(layout.top_cells.map(&:name) == ["TOP"], "#{name}: expected TOP as the only root")
  layout
end

single = layout_at("simple")
polygon = single.top_cell.shapes(single.layer(4, 2)).each.to_a
verify(polygon.length == 1, "simple: expected one polygon on 4/2")
verify(polygon.first.bbox == Box.new(200, -700, 1100, -100), "simple: wrong position or dimensions")

layout = layout_at("hierarchy")
top = layout.top_cell
verify(layout.cells == 3, "hierarchy: expected TOP and two scale variants")
actual_refs = top.each_inst.map do |instance|
  t = instance.cplx_trans
  [t.disp.x, t.disp.y, t.angle.round % 360, t.is_mirror?, instance.cell.name]
end.sort

standard = "logic_cell"
variant = "logic_cell_V2"
expected_refs = [
  [5000,-10000,0,false,standard], [20000,-9000,270,false,standard],
  [31000,-14000,180,false,standard], [36000,-15000,90,false,standard],
  [51000,-10000,180,true,standard], [55000,-14000,0,true,standard],
  [66000,-15000,90,false,standard], [75000,-10000,0,false,variant],
  [107000,-10000,180,true,variant]
]
verify(actual_refs == expected_refs, "hierarchy: wrong SREF positions, orientations or targets: #{actual_refs.inspect}")

# Independently specified die-viewer footprints in DBU after changing Y up.
# The 90 degree member has an overridden bounding box and the mirrored member
# has a photo warp; the two transforms must only use the physical cell layers.
expected_boxes = [
  [5300,-11600,7100,-10500], [18400,-11100,19500,-9300],
  [28900,-13500,30700,-12400], [36500,-14700,37600,-12900],
  [48900,-11600,50700,-10500], [55300,-13500,57100,-12400],
  [66500,-14700,67600,-12900], [75600,-13200,79200,-11000],
  [102800,-13200,106400,-11000]
]
base_contour = [[300,-500],[2100,-500],[2100,-900],[700,-900],[700,-1600],[300,-1600]]
expected_region = Region.new
expected_refs.each do |x, y, angle, mirror, name|
  scale = name == variant ? 2 : 1
  transform = ICplxTrans.new(scale, angle, mirror, x, y)
  expected_region.insert(Polygon.new(base_contour.map { |px, py| Point.new(px, py) }).transformed(transform))
end
diffusion = layout.layer(11, 3)
actual_region = Region.new(top.begin_shapes_rec(diffusion))
verify((actual_region ^ expected_region).is_empty?, "flattened diffusion differs from independent expected polygons")
verify(actual_region.each.map { |shape| [shape.bbox.left, shape.bbox.bottom, shape.bbox.right, shape.bbox.top] }.sort ==
       expected_boxes, "wrong world extents of rotated, mirrored or scaled geometry")

wire1 = top.shapes(layout.layer(21, 8)).each.to_a
wire2 = top.shapes(layout.layer(22, 7)).each.to_a
verify(wire1.length == 1 && wire2.length == 2, "wrong wire layer/datatype or element count")
verify((wire1 + wire2).all? { |shape| shape.is_path? && shape.path.width == 600 }, "wire width is not 0.6 micrometres")
vias = top.shapes(layout.layer(30, 9)).each.to_a
verify(vias.length == 1 && vias.first.bbox == Box.new(47800, -5200, 48200, -4800), "via is absent, misplaced, or an extra via was inferred")
verify(top.shapes(layout.layer(4, 2)).each.to_a.length == 1, "direct TOP geometry missing")
verify(layout.get_info(layout.layer(12, 0)).datatype == 0, "contact layer missing")
puts "KLayout: geometry, DBU, paths, via, layer/datatype, SREF and flattened equivalence passed"
