use shitateya_core::features::scene3d::domain::{
    extract_mtl_map_kd_paths, extract_obj_mtllibs, parse_mtl_str_with_textures, MeshTexture3D,
};

#[test]
fn scene3d_parsers_preserve_hash_and_consecutive_spaces_in_obj_and_mtl() {
    let obj_text = "\
# leading comment
mtllib prop #2.mtl
mtllib hero#1.mtl
mtllib UPPER #3.MTL
mtllib std.mtl # trailing comment
";
    let mtl_text = "\
newmtl m1
map_Kd wood #1.png
newmtl m2
map_Kd wood  #2.png
newmtl m3
map_Kd -s 1 1 wood #1 #final.PNG
newmtl m4
map_Kd v1.png_pack/glow #4.png # diffuse comment
newmtl m5
map_Kd -o 0.5 0.5 -bm 1.0 emit.png
";

    let got_mtls = extract_obj_mtllibs(obj_text);
    let got_map = extract_mtl_map_kd_paths(mtl_text);

    let mut loaded_paths = Vec::new();
    let (_mats, _texs) = parse_mtl_str_with_textures(mtl_text, |rel| {
        loaded_paths.push(rel.to_string());
        Some(MeshTexture3D {
            width: 1,
            height: 1,
            pixels: vec![255, 255, 255, 255],
        })
    });
    println!("GOT_MTLS={got_mtls:?}");
    println!("GOT_MAP={got_map:?}");
    println!("LOADED_PATHS={loaded_paths:?}");

    assert_eq!(
        got_mtls,
        vec!["prop #2.mtl", "hero#1.mtl", "UPPER #3.MTL", "std.mtl"]
    );
    assert_eq!(got_map.get("m1").map(String::as_str), Some("wood #1.png"));
    assert_eq!(got_map.get("m2").map(String::as_str), Some("wood  #2.png"));
    assert_eq!(
        got_map.get("m3").map(String::as_str),
        Some("wood #1 #final.PNG")
    );
    assert_eq!(
        got_map.get("m4").map(String::as_str),
        Some("v1.png_pack/glow #4.png")
    );
    assert_eq!(got_map.get("m5").map(String::as_str), Some("emit.png"));
    assert_eq!(
        loaded_paths,
        vec![
            "wood #1.png",
            "wood  #2.png",
            "wood #1 #final.PNG",
            "v1.png_pack/glow #4.png",
            "emit.png",
        ]
    );
}
