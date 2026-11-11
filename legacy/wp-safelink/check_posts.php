<?php
require('/home/mrtech.cc/public_html/wp-load.php');
$posts = get_posts(array('numberposts' => -1, 'post_status' => 'any', 'post_type' => 'any'));
foreach ($posts as $p) {
    echo $p->ID . " | " . $p->post_name . " | " . $p->post_status . " | " . $p->post_type . " | " . get_permalink($p->ID) . PHP_EOL;
}
